//! Read-only Gemini explanation orchestration for ASTRYX.
//!
//! Builds a bounded, location-aware snapshot from the local SQLite analysis
//! database (graph neighborhood, symbols, cycles, and source excerpts), calls
//! the authenticated Supabase Edge Function proxy, handles bounded read-only
//! tool calls, and validates every returned citation against real scanned data.

pub mod byok;
mod client;
mod context;
mod tools;

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

use crate::{analysis_store, project_store, AppState};
use client::{request_gemini, supabase_function_url, AiUsageQuota, RequestFailure};
use context::{extract_candidate_and_calls, make_context, make_prompt, parse_draft, user_message};
use tools::{
    is_scanned_file, read_source_excerpt, run_agent_tool, validate_relative_path, AgentToolContext,
};

const MAX_QUESTION_CHARS: usize = 1_000;
const MAX_HUB_EXCERPT_LINES: usize = 75;
const MAX_SOURCE_CONTEXT_LINES: usize = 200;
const MAX_GRAPH_NODES: usize = 160;
const MAX_CONTEXT_SYMBOLS: usize = 90;
const MAX_CONTEXT_CYCLES: usize = 12;
const MAX_AI_CITATIONS: usize = 12;
const MAX_AGENT_TOOL_ROUNDS: usize = 4;
const MAX_AGENT_TOOL_CALLS: usize = 10;

// None lets the Edge Function pick the first healthy model from its full free-tier pool;
// explicit models serve as secondary client-side fallbacks on transient failures.
const CLIENT_FALLBACK_ATTEMPTS: [Option<&str>; 3] = [
    None,
    Some("gemini-3.1-flash-lite"),
    Some("gemini-2.5-flash-lite"),
];

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiSuggestion {
    pub title: String,
    pub reason: String,
    #[serde(default)]
    pub affected_files: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiCitation {
    pub path: String,
    pub line: usize,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiExplanation {
    pub explanation: String,
    pub suggestions: Vec<GeminiSuggestion>,
    pub citations: Vec<GeminiCitation>,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<AiUsageQuota>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainCodebaseRequest {
    pub project_id: String,
    pub analysis_id: String,
    pub selected_path: Option<String>,
    #[serde(default)]
    pub selected_folder: Option<String>,
    #[serde(default)]
    pub focus_summary: Option<String>,
    pub mode: String,
    pub question: String,
    #[serde(default)]
    pub access_token: String,
    #[serde(default)]
    pub supabase_url: String,
    #[serde(default)]
    pub supabase_publishable_key: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiActivityEvent {
    pub project_id: String,
    pub analysis_id: String,
    pub active: bool,
    pub kind: &'static str,
    pub target: Option<String>,
    pub line_start: Option<usize>,
    pub line_end: Option<usize>,
    pub label: String,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn emit_ai_activity(
    app: &AppHandle,
    project_id: &str,
    analysis_id: &str,
    active: bool,
    kind: &'static str,
    target: Option<&str>,
    line_range: Option<(usize, usize)>,
    label: impl Into<String>,
) {
    let _ = app.emit(
        "ai://activity",
        AiActivityEvent {
            project_id: project_id.to_owned(),
            analysis_id: analysis_id.to_owned(),
            active,
            kind,
            target: target.map(str::to_owned),
            line_start: line_range.map(|(start, _)| start),
            line_end: line_range.map(|(_, end)| end),
            label: label.into(),
        },
    );
}

#[tauri::command]
pub fn cancel_ai_request(state: State<'_, AppState>) {
    state.ai_cancel_tx.send_modify(|generation| {
        *generation = generation.wrapping_add(1);
    });
}

#[tauri::command]
pub async fn explain_codebase(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ExplainCodebaseRequest,
) -> Result<GeminiExplanation, String> {
    let project_id = request.project_id.clone();
    let analysis_id = request.analysis_id.clone();
    let mut cancel_rx = state.ai_cancel_tx.subscribe();
    let start_gen = *cancel_rx.borrow();
    let result = tokio::select! {
        res = explain_codebase_inner(&app, &state, request) => res,
        _ = cancel_rx.wait_for(|&generation| generation != start_gen) => Err("Request cancelled.".to_owned()),
    };
    emit_ai_activity(
        &app,
        &project_id,
        &analysis_id,
        false,
        "done",
        None,
        None,
        "Done",
    );
    result
}

async fn explain_codebase_inner(
    app: &AppHandle,
    state: &State<'_, AppState>,
    request: ExplainCodebaseRequest,
) -> Result<GeminiExplanation, String> {
    let ExplainCodebaseRequest {
        project_id,
        analysis_id,
        selected_path,
        selected_folder,
        focus_summary,
        mode,
        question,
        access_token,
        supabase_url,
        supabase_publishable_key,
    } = request;

    if !matches!(
        mode.as_str(),
        "auto" | "architecture" | "file" | "suggestions"
    ) {
        return Err("Choose a valid explanation mode.".to_owned());
    }
    let question = question.trim();
    if question.is_empty() || question.chars().count() > MAX_QUESTION_CHARS {
        return Err("Enter a question under 1,000 characters.".to_owned());
    }
    let effective_mode = resolve_effective_mode(mode.as_str(), question, selected_path.as_deref());
    if effective_mode == "file" && selected_path.is_none() {
        return Err("Select a file before requesting a file explanation.".to_owned());
    }

    let active_byok = crate::ai_providers::load_active_provider(app)?;
    let endpoint = if active_byok.is_none() {
        let endpoint = supabase_function_url(&supabase_url)?;
        if access_token.is_empty() || access_token.len() > 8_192 {
            return Err("Sign in with Google or configure your own AI API key first.".to_owned());
        }
        if supabase_publishable_key.is_empty() || supabase_publishable_key.len() > 512 {
            return Err("The ASTRYX AI service is not configured.".to_owned());
        }
        Some(endpoint)
    } else {
        None
    };

    let project = project_store::get_validated(&state.database, &project_id)
        .await
        .map_err(|_| "The selected project is unavailable.".to_owned())?;
    let selected_path = selected_path
        .map(|path| validate_relative_path(&path).map(str::to_owned))
        .transpose()?;
    let selected_folder = selected_folder
        .map(|path| validate_relative_path(&path).map(str::to_owned))
        .transpose()?;
    let focus_summary = focus_summary
        .map(|value| value.trim().chars().take(240).collect::<String>())
        .filter(|value| !value.is_empty());
    if let Some(path) = selected_path.as_deref() {
        if !is_scanned_file(&state.database, &project_id, &analysis_id, path).await? {
            return Err("The selected file is not part of this saved analysis.".to_owned());
        }
    }

    emit_ai_activity(
        app,
        &project_id,
        &analysis_id,
        true,
        "graph",
        selected_folder.as_deref().or(selected_path.as_deref()),
        None,
        match (selected_folder.as_deref(), selected_path.as_deref()) {
            (_, Some(path)) => format!("Inspecting graph around {path}"),
            (Some(folder), _) => format!("Inspecting module {folder}/"),
            _ => "Loading architecture graph".to_owned(),
        },
    );

    let mut graph = analysis_store::graph(
        &state.database,
        &project_id,
        &analysis_id,
        selected_path.as_deref(),
        selected_folder.as_deref(),
        MAX_GRAPH_NODES,
        2,
    )
    .await
    .map_err(|_| "Saved architecture data could not be loaded.".to_owned())?
    .ok_or_else(|| "This saved analysis is no longer available.".to_owned())?;

    if selected_path.is_none() {
        if let Ok(roots) = analysis_store::root_candidates(
            &state.database,
            &analysis_id,
            selected_folder.as_deref(),
            24,
        )
        .await
        {
            merge_root_candidates(&mut graph.nodes, roots);
        }
    }

    let cycles = analysis_store::top_cycles(&state.database, &analysis_id, MAX_CONTEXT_CYCLES)
        .await
        .map_err(|_| "Saved architecture cycles could not be loaded.".to_owned())?;

    let broad_scan = needs_broad_codebase_scan(question, effective_mode, selected_path.as_deref());
    let root_read_limit = if broad_scan { 5 } else { 3 };
    let root_reads = if selected_path.is_none() || broad_scan {
        pick_architectural_roots(&graph.nodes, selected_folder.as_deref(), root_read_limit)
    } else {
        Vec::new()
    };

    // Proactively search for files matching identifiers or filenames mentioned in the question
    // so both hosted and BYOK models immediately receive relevant cross-codebase files.
    let mut question_matched_paths = Vec::new();
    for hint in extract_question_file_hints(question) {
        if question_matched_paths.len() >= 2 {
            break;
        }
        if let Ok(matches) =
            analysis_store::search_files(&state.database, &project_id, &analysis_id, &hint).await
        {
            for item in matches {
                if selected_path.as_deref() == Some(item.relative_path.as_str())
                    || root_reads.iter().any(|p| p == &item.relative_path)
                    || question_matched_paths
                        .iter()
                        .any(|p| p == &item.relative_path)
                {
                    continue;
                }
                question_matched_paths.push(item.relative_path);
                if question_matched_paths.len() >= 2 {
                    break;
                }
            }
        }
    }

    let mut symbol_reads = root_reads.clone();
    symbol_reads.extend(question_matched_paths.iter().cloned());
    let symbol_paths: Vec<&str> =
        select_symbol_paths(&graph, selected_path.as_deref(), &symbol_reads, 36);
    let symbols = analysis_store::top_symbols_for_files(
        &state.database,
        &analysis_id,
        &symbol_paths,
        MAX_CONTEXT_SYMBOLS,
    )
    .await
    .unwrap_or_default();

    let uncommitted_root = project.canonical_path.clone();
    let uncommitted = tauri::async_runtime::spawn_blocking(move || {
        crate::live_watch::read_uncommitted_changes(&uncommitted_root)
    })
    .await
    .unwrap_or_default();

    let mut excerpt_targets: Vec<(String, usize)> = Vec::new();
    let mut seen_targets = HashSet::new();
    for path in uncommitted.changed_files.iter().take(2) {
        if seen_targets.insert(path.clone()) {
            excerpt_targets.push((path.clone(), MAX_HUB_EXCERPT_LINES));
        }
    }
    for path in question_matched_paths {
        if seen_targets.insert(path.clone()) {
            excerpt_targets.push((path, MAX_HUB_EXCERPT_LINES));
        }
    }
    // Emit secondary roots first and #1 primary root (or selected file) last so
    // Code Inspector opens and lands on the primary target.
    for path in root_reads.into_iter().rev() {
        if seen_targets.insert(path.clone()) {
            excerpt_targets.push((path, MAX_HUB_EXCERPT_LINES));
        }
    }
    if let Some(path) = selected_path.as_deref() {
        if seen_targets.insert(path.to_owned()) {
            excerpt_targets.push((path.to_owned(), MAX_SOURCE_CONTEXT_LINES));
        }
    }
    for (path, max_lines) in &excerpt_targets {
        emit_ai_activity(
            app,
            &project_id,
            &analysis_id,
            true,
            "read",
            Some(path.as_str()),
            Some((1, *max_lines)),
            format!("Reading {path}"),
        );
    }
    let source_excerpts = if excerpt_targets.is_empty() {
        Vec::new()
    } else {
        let root = project.canonical_path.clone();
        tauri::async_runtime::spawn_blocking(move || {
            excerpt_targets
                .into_iter()
                .filter_map(|(path, max_lines)| {
                    read_source_excerpt(&root, &path)
                        .ok()
                        .map(|excerpt| (excerpt, max_lines))
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default()
    };
    for (excerpt, max_lines) in &source_excerpts {
        let total_lines = excerpt
            .content
            .lines()
            .count()
            .clamp(1, (*max_lines).max(1));
        emit_ai_activity(
            app,
            &project_id,
            &analysis_id,
            true,
            "read",
            Some(excerpt.path.as_str()),
            Some((1, total_lines)),
            format!("Scanning {} (L1-{})", excerpt.path, total_lines),
        );
    }
    if let Some(path) = selected_path.as_deref() {
        if !source_excerpts
            .iter()
            .any(|(excerpt, _)| excerpt.path == path)
        {
            return Err("The selected source file could not be read.".to_owned());
        }
    }

    let symbol_calls = if let Some(path) = selected_path.as_deref() {
        crate::call_graph::calls_for_file(&state.database, &analysis_id, path, 40)
            .await
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let (context, mut valid_paths, mut valid_citations) = make_context(
        &graph,
        &symbols,
        &cycles,
        &source_excerpts,
        &uncommitted,
        &symbol_calls,
        selected_path.as_deref(),
        selected_folder.as_deref(),
        focus_summary.as_deref(),
    );
    let prompt = make_prompt(
        effective_mode,
        question,
        selected_path.as_deref(),
        selected_folder.as_deref(),
        focus_summary.as_deref(),
        &context,
    );

    if let Some(provider) = active_byok {
        let mut tool_ctx = AgentToolContext {
            app,
            state: state.inner(),
            project_id: &project_id,
            analysis_id: &analysis_id,
            project_root: &project.canonical_path,
            selected_path: selected_path.as_deref(),
            valid_paths: &mut valid_paths,
            valid_citations: &mut valid_citations,
        };
        let (draft, model_label) =
            byok::explain_with_provider(&mut tool_ctx, &provider, &prompt).await?;
        return Ok(finalize_explanation(
            draft,
            model_label,
            None,
            &valid_paths,
            &valid_citations,
        ));
    }

    let endpoint = endpoint.ok_or_else(|| "The ASTRYX AI service is not configured.".to_owned())?;
    let mut last_error = String::new();
    for initial_model in CLIENT_FALLBACK_ATTEMPTS {
        let mut round_ctx = RunContext {
            app,
            state: state.inner(),
            endpoint: &endpoint,
            publishable_key: &supabase_publishable_key,
            access_token: &access_token,
            project_id: &project_id,
            analysis_id: &analysis_id,
            project_root: &project.canonical_path,
            selected_path: selected_path.as_deref(),
            valid_paths: &mut valid_paths,
            valid_citations: &mut valid_citations,
        };
        match run_explanation_session(&mut round_ctx, &prompt, initial_model).await {
            Ok((draft, model, usage)) => {
                return Ok(finalize_explanation(
                    draft,
                    model,
                    usage,
                    &valid_paths,
                    &valid_citations,
                ));
            }
            Err(RequestFailure::Fatal(msg)) => return Err(msg),
            Err(RequestFailure::Retryable(msg)) => {
                last_error = msg;
            }
        }
    }

    Err(if last_error.is_empty() {
        "The AI agent could not complete its response.".to_owned()
    } else {
        last_error
    })
}

struct RunContext<'a> {
    app: &'a AppHandle,
    state: &'a AppState,
    endpoint: &'a reqwest::Url,
    publishable_key: &'a str,
    access_token: &'a str,
    project_id: &'a str,
    analysis_id: &'a str,
    project_root: &'a str,
    selected_path: Option<&'a str>,
    valid_paths: &'a mut HashSet<String>,
    valid_citations: &'a mut HashSet<(String, usize)>,
}

async fn run_explanation_session(
    ctx: &mut RunContext<'_>,
    prompt: &str,
    initial_model: Option<&str>,
) -> Result<(context::GeminiDraft, String, Option<AiUsageQuota>), RequestFailure> {
    let mut contents = vec![user_message(prompt)];
    let mut run_id: Option<String> = None;
    let mut pinned_model: Option<String> = initial_model.map(str::to_owned);
    let mut latest_usage: Option<AiUsageQuota> = None;
    let mut tool_call_count = 0usize;
    let mut seen_tool_calls = HashSet::<String>::new();

    for tool_round in 0..=MAX_AGENT_TOOL_ROUNDS {
        let allow_tools =
            tool_round < MAX_AGENT_TOOL_ROUNDS && tool_call_count < MAX_AGENT_TOOL_CALLS;
        emit_ai_activity(
            ctx.app,
            ctx.project_id,
            ctx.analysis_id,
            true,
            "think",
            pinned_model.as_deref(),
            None,
            if tool_round == 0 {
                "Synthesizing architecture answer…".to_owned()
            } else {
                "Analyzing gathered file evidence…".to_owned()
            },
        );
        let response = match request_gemini(
            &ctx.state.http_client,
            ctx.endpoint,
            ctx.publishable_key,
            ctx.access_token,
            &contents,
            run_id.as_deref(),
            pinned_model.as_deref(),
            allow_tools,
        )
        .await
        {
            Ok(response) => response,
            Err(RequestFailure::Retryable(msg)) if tool_round > 0 => {
                return Err(RequestFailure::Fatal(msg));
            }
            Err(err) => return Err(err),
        };

        let current_model = response.model.clone();
        if response.usage.is_some() {
            latest_usage = response.usage;
        }
        run_id = Some(response.run_id);
        pinned_model = Some(current_model.clone());

        let (candidate_content, tool_calls) =
            extract_candidate_and_calls(&response.gemini).map_err(RequestFailure::Retryable)?;
        if tool_calls.is_empty() {
            let draft = parse_draft(&response.gemini).map_err(RequestFailure::Retryable)?;
            return Ok((draft, current_model, latest_usage));
        }
        if !allow_tools {
            return Err(RequestFailure::Fatal(
                "The AI agent reached its safe read-only tool limit.".to_owned(),
            ));
        }

        contents.push(candidate_content);
        let mut function_responses = Vec::with_capacity(tool_calls.len());
        for (name, args) in tool_calls {
            let result = if tool_call_count >= MAX_AGENT_TOOL_CALLS {
                json!({ "error": "Tool call limit reached. Answer concisely from available evidence." })
            } else {
                let call_key = format!("{name}:{args}");
                if !seen_tool_calls.insert(call_key) {
                    json!({ "error": "Already inspected with identical arguments. Answer from existing evidence." })
                } else {
                    tool_call_count += 1;
                    let mut tool_ctx = AgentToolContext {
                        app: ctx.app,
                        state: ctx.state,
                        project_id: ctx.project_id,
                        analysis_id: ctx.analysis_id,
                        project_root: ctx.project_root,
                        selected_path: ctx.selected_path,
                        valid_paths: ctx.valid_paths,
                        valid_citations: ctx.valid_citations,
                    };
                    match run_agent_tool(&mut tool_ctx, &name, &args).await {
                        Ok(result) => result,
                        Err(message) => json!({ "error": message }),
                    }
                }
            };
            function_responses.push(json!({
                "functionResponse": {
                    "name": name,
                    "response": result
                }
            }));
        }
        contents.push(Value::Object(
            [
                ("role".to_owned(), json!("user")),
                ("parts".to_owned(), Value::Array(function_responses)),
            ]
            .into_iter()
            .collect(),
        ));
    }

    Err(RequestFailure::Retryable(
        "The AI agent could not complete its response.".to_owned(),
    ))
}

fn finalize_explanation(
    draft: context::GeminiDraft,
    model: String,
    usage: Option<AiUsageQuota>,
    valid_paths: &HashSet<String>,
    valid_citations: &HashSet<(String, usize)>,
) -> GeminiExplanation {
    let mut citations = draft
        .citations
        .into_iter()
        .filter(|citation| {
            valid_paths.contains(citation.path.as_str())
                && valid_citations.contains(&(citation.path.clone(), citation.line))
        })
        .take(MAX_AI_CITATIONS)
        .collect::<Vec<_>>();
    citations.dedup_by(|left, right| left.path == right.path && left.line == right.line);

    let mut suggestions = draft.suggestions;
    for suggestion in &mut suggestions {
        suggestion
            .affected_files
            .retain(|path| valid_paths.contains(path.as_str()));
        suggestion.affected_files.sort_unstable();
        suggestion.affected_files.dedup();
        suggestion.affected_files.truncate(6);
    }

    GeminiExplanation {
        explanation: draft.explanation.trim().to_owned(),
        suggestions: suggestions.into_iter().take(5).collect(),
        citations,
        model,
        usage,
    }
}

fn merge_root_candidates(
    nodes: &mut Vec<analysis_store::AnalysisGraphNode>,
    roots: Vec<analysis_store::AnalysisGraphNode>,
) {
    let existing: HashSet<String> = nodes.iter().map(|n| n.relative_path.clone()).collect();
    let mut additions: Vec<analysis_store::AnalysisGraphNode> = roots
        .into_iter()
        .filter(|candidate| !existing.contains(&candidate.relative_path))
        .collect();
    if additions.is_empty() {
        return;
    }
    additions.append(nodes);
    *nodes = additions;
}

fn file_stem_lower(path: &str) -> String {
    let file_name = path.rsplit('/').next().unwrap_or(path);
    let stem = file_name.split('.').next().unwrap_or(file_name);
    stem.to_ascii_lowercase()
}

fn is_passive_utility_file(stem: &str) -> bool {
    matches!(
        stem,
        "theme"
            | "themes"
            | "style"
            | "styles"
            | "color"
            | "colors"
            | "palette"
            | "tokens"
            | "constants"
            | "constant"
            | "types"
            | "type"
            | "interfaces"
            | "fonts"
            | "font"
            | "icons"
            | "icon"
            | "assets"
            | "config"
            | "env"
    )
}

fn is_entry_file(stem: &str) -> bool {
    matches!(
        stem,
        "main"
            | "app"
            | "_app"
            | "index"
            | "_layout"
            | "layout"
            | "server"
            | "lib"
            | "mod"
            | "program"
            | "router"
            | "routes"
            | "cli"
            | "entrypoint"
            | "page"
            | "bootstrap"
            | "init"
    )
}

fn score_architectural_root(
    node: &analysis_store::AnalysisGraphNode,
    selected_folder: Option<&str>,
) -> i32 {
    let path = node.relative_path.as_str();
    let stem = file_stem_lower(path);
    let in_deg = i32::try_from(node.in_degree).unwrap_or(100);
    let out_deg = i32::try_from(node.out_degree).unwrap_or(100);

    let mut score = 0i32;

    if let Some(folder) = selected_folder {
        let prefix = format!("{folder}/");
        if path.starts_with(&prefix) {
            score += 220;
        }
    }

    // True architectural roots sit at the top of the dependency DAG (no local importers, active fan-out).
    if in_deg == 0 && out_deg > 0 {
        score += 140;
    } else if out_deg > 0 && out_deg >= in_deg {
        score += 65;
    } else if out_deg > 0 {
        score += 25;
    } else if in_deg > 0 {
        // Pure leaf dependencies imported everywhere (e.g. theme.js, constants.ts) should never lead.
        score -= 110;
    }

    score += (out_deg.min(12)) * 4;

    if is_entry_file(&stem) {
        score += if out_deg > 0 { 80 } else { 15 };
    }
    if is_passive_utility_file(&stem) {
        score -= 130;
    }

    let relative_part = selected_folder
        .and_then(|folder| path.strip_prefix(&format!("{folder}/")))
        .unwrap_or(path);
    let depth = relative_part.matches('/').count() as i32;
    score += (32 - depth * 8).max(0);

    score
}

fn pick_architectural_roots(
    nodes: &[analysis_store::AnalysisGraphNode],
    selected_folder: Option<&str>,
    count: usize,
) -> Vec<String> {
    if nodes.is_empty() || count == 0 {
        return Vec::new();
    }

    let mut ranked: Vec<(&analysis_store::AnalysisGraphNode, i32)> = nodes
        .iter()
        .map(|node| (node, score_architectural_root(node, selected_folder)))
        .collect();

    ranked.sort_by(|(a, score_a), (b, score_b)| {
        score_b
            .cmp(score_a)
            .then_with(|| a.relative_path.len().cmp(&b.relative_path.len()))
            .then_with(|| a.relative_path.cmp(&b.relative_path))
    });

    ranked
        .into_iter()
        .take(count)
        .map(|(node, _)| node.relative_path.clone())
        .collect()
}

fn select_symbol_paths<'a>(
    graph: &'a analysis_store::AnalysisGraphSnapshot,
    selected_path: Option<&'a str>,
    root_reads: &'a [String],
    limit: usize,
) -> Vec<&'a str> {
    let mut chosen = Vec::with_capacity(limit);
    let mut seen = HashSet::<&str>::new();

    if let Some(path) = selected_path {
        if seen.insert(path) {
            chosen.push(path);
        }
        // Prioritize direct callers & dependencies of the selected file before unrelated files.
        for edge in &graph.edges {
            if chosen.len() >= limit {
                break;
            }
            if edge.from_path == path && seen.insert(edge.to_path.as_str()) {
                chosen.push(edge.to_path.as_str());
            } else if edge.to_path == path && seen.insert(edge.from_path.as_str()) {
                chosen.push(edge.from_path.as_str());
            }
        }
    } else {
        for path in root_reads {
            if chosen.len() >= limit {
                break;
            }
            if seen.insert(path.as_str()) {
                chosen.push(path.as_str());
            }
        }
    }

    for node in &graph.nodes {
        if chosen.len() >= limit {
            break;
        }
        if seen.insert(node.relative_path.as_str()) {
            chosen.push(node.relative_path.as_str());
        }
    }
    chosen
}

fn resolve_effective_mode<'a>(
    requested: &'a str,
    question: &str,
    selected_path: Option<&str>,
) -> &'a str {
    if requested != "auto" {
        return requested;
    }
    let lower = question.to_ascii_lowercase();
    let wants_review = [
        "review",
        "refactor",
        "improve",
        "improvement",
        "suggest",
        "bug",
        "issue",
        "security",
        "vulnerab",
        "audit",
        "clean up",
        "cleanup",
        "dead code",
        "unused",
        "optimi",
        "smell",
        "fix",
        "risk",
        "debt",
    ]
    .iter()
    .any(|kw| lower.contains(kw));
    if wants_review {
        return "suggestions";
    }

    let wants_repo_overview = [
        "whole codebase",
        "entire codebase",
        "entire repo",
        "whole repo",
        "architecture",
        "overview",
        "project structure",
        "all files",
        "across the",
        "how does the app",
        "how does this project",
    ]
    .iter()
    .any(|kw| lower.contains(kw));
    if wants_repo_overview {
        return "architecture";
    }

    if selected_path.is_some() {
        "file"
    } else {
        "architecture"
    }
}

fn needs_broad_codebase_scan(
    question: &str,
    effective_mode: &str,
    selected_path: Option<&str>,
) -> bool {
    if selected_path.is_none() {
        return true;
    }
    let lower = question.to_ascii_lowercase();
    effective_mode == "architecture"
        || [
            "whole",
            "entire",
            "all files",
            "codebase",
            "everywhere",
            "across",
            "end-to-end",
            "end to end",
            "audit",
        ]
        .iter()
        .any(|kw| lower.contains(kw))
}

fn extract_question_file_hints(question: &str) -> Vec<String> {
    let mut hints = Vec::new();
    for raw in question.split_whitespace() {
        let token = raw.trim_matches(|ch: char| {
            matches!(
                ch,
                '`' | '"' | '\'' | ',' | ';' | ':' | '(' | ')' | '[' | ']' | '{' | '}' | '?' | '!'
            )
        });
        if token.len() < 3 || token.len() > 80 {
            continue;
        }
        let looks_like_path_or_file = token.contains('/')
            || token.rsplit_once('.').is_some_and(|(stem, ext)| {
                !stem.is_empty()
                    && matches!(
                        ext.to_ascii_lowercase().as_str(),
                        "ts" | "tsx"
                            | "js"
                            | "jsx"
                            | "rs"
                            | "py"
                            | "go"
                            | "java"
                            | "cpp"
                            | "cc"
                            | "c"
                            | "h"
                            | "hpp"
                            | "cs"
                            | "php"
                            | "sql"
                            | "toml"
                            | "json"
                    )
            });
        if looks_like_path_or_file && !hints.iter().any(|existing| existing == token) {
            hints.push(token.to_owned());
            if hints.len() >= 3 {
                break;
            }
        }
    }
    hints
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::analysis_store::AnalysisGraphNode;

    fn node(path: &str, in_degree: i64, out_degree: i64) -> AnalysisGraphNode {
        AnalysisGraphNode {
            relative_path: path.to_owned(),
            language: "javascript".to_owned(),
            size_bytes: 1024,
            in_degree,
            out_degree,
        }
    }

    #[test]
    fn overview_prefers_architectural_roots_over_leaf_theme_files() {
        let nodes = vec![
            node("src/styles/theme.js", 38, 0),
            node("src/utils/constants.js", 25, 0),
            node("src/components/Button.jsx", 14, 1),
            node("src/app/_layout.jsx", 0, 7),
            node("src/App.jsx", 1, 5),
        ];

        let picked = pick_architectural_roots(&nodes, None, 2);
        assert_eq!(picked[0], "src/app/_layout.jsx");
        assert_eq!(picked[1], "src/App.jsx");
    }

    #[test]
    fn folder_mode_prefers_entry_files_inside_selected_folder() {
        let nodes = vec![
            node("src/theme.js", 40, 0),
            node("src/services/helpers.js", 6, 0),
            node("src/services/apiService.js", 2, 4),
            node("src/services/index.js", 0, 5),
        ];

        let picked = pick_architectural_roots(&nodes, Some("src/services"), 2);
        assert_eq!(picked[0], "src/services/index.js");
        assert_eq!(picked[1], "src/services/apiService.js");
    }

    #[test]
    fn auto_mode_infers_review_file_and_architecture_intents() {
        assert_eq!(
            resolve_effective_mode(
                "auto",
                "Review this for security issues and dead code",
                None
            ),
            "suggestions"
        );
        assert_eq!(
            resolve_effective_mode("auto", "What does this file export?", Some("src/App.tsx")),
            "file"
        );
        assert_eq!(
            resolve_effective_mode(
                "auto",
                "Explain the whole codebase architecture",
                Some("src/App.tsx")
            ),
            "architecture"
        );
        assert_eq!(
            resolve_effective_mode("auto", "How does data flow?", None),
            "architecture"
        );
    }

    #[test]
    fn extracts_explicit_file_and_path_hints_from_questions() {
        let hints = extract_question_file_hints(
            "Compare `src/lib/gemini.ts` with dead_code.rs and ignore hello.world?",
        );
        assert_eq!(hints, vec!["src/lib/gemini.ts", "dead_code.rs"]);
    }
}
