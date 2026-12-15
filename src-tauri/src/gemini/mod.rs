//! Read-only Gemini explanation orchestration for ASTRYX.
//!
//! Builds a bounded, location-aware snapshot from the local SQLite analysis
//! database (graph neighborhood, symbols, cycles, and source excerpts), calls
//! the authenticated Supabase Edge Function proxy, handles bounded read-only
//! tool calls, and validates every returned citation against real scanned data.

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
const MAX_HUB_EXCERPT_LINES: usize = 45;
const MAX_SOURCE_CONTEXT_LINES: usize = 160;
const MAX_GRAPH_NODES: usize = 90;
const MAX_CONTEXT_SYMBOLS: usize = 50;
const MAX_CONTEXT_CYCLES: usize = 8;
const MAX_AI_CITATIONS: usize = 12;
const MAX_AGENT_TOOL_ROUNDS: usize = 2;
const MAX_AGENT_TOOL_CALLS: usize = 4;

// None lets the Edge Function pick the first healthy model from its full free-tier pool;
// explicit models serve as secondary client-side fallbacks on transient failures.
const CLIENT_FALLBACK_ATTEMPTS: [Option<&str>; 3] = [
    None,
    Some("gemini-3.6-flash"),
    Some("gemini-3.5-flash-lite"),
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
    pub access_token: String,
    pub supabase_url: String,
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
pub async fn explain_codebase(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ExplainCodebaseRequest,
) -> Result<GeminiExplanation, String> {
    let project_id = request.project_id.clone();
    let analysis_id = request.analysis_id.clone();
    let result = explain_codebase_inner(&app, &state, request).await;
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

    if !matches!(mode.as_str(), "architecture" | "file" | "suggestions") {
        return Err("Choose an architecture, file, or improvement request.".to_owned());
    }
    let question = question.trim();
    if question.is_empty() || question.chars().count() > MAX_QUESTION_CHARS {
        return Err("Enter a question under 1,000 characters.".to_owned());
    }
    if mode == "file" && selected_path.is_none() {
        return Err("Select a file before requesting a file explanation.".to_owned());
    }

    let endpoint = supabase_function_url(&supabase_url)?;
    if access_token.is_empty() || access_token.len() > 8_192 {
        return Err("Sign in with Google before requesting an explanation.".to_owned());
    }
    if supabase_publishable_key.is_empty() || supabase_publishable_key.len() > 512 {
        return Err("The ASTRYX AI service is not configured.".to_owned());
    }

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

    let graph = analysis_store::graph(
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
    let cycles = analysis_store::top_cycles(&state.database, &analysis_id, MAX_CONTEXT_CYCLES)
        .await
        .map_err(|_| "Saved architecture cycles could not be loaded.".to_owned())?;

    let symbol_paths: Vec<&str> = if let Some(path) = selected_path.as_deref() {
        std::iter::once(path)
            .chain(
                graph
                    .nodes
                    .iter()
                    .map(|node| node.relative_path.as_str())
                    .filter(|p| *p != path),
            )
            .take(24)
            .collect()
    } else {
        graph
            .nodes
            .iter()
            .take(24)
            .map(|node| node.relative_path.as_str())
            .collect()
    };
    let symbols = analysis_store::top_symbols_for_files(
        &state.database,
        &analysis_id,
        &symbol_paths,
        MAX_CONTEXT_SYMBOLS,
    )
    .await
    .unwrap_or_default();

    let excerpt_targets: Vec<(String, usize)> = if let Some(path) = selected_path.as_deref() {
        vec![(path.to_owned(), MAX_SOURCE_CONTEXT_LINES)]
    } else {
        graph
            .nodes
            .iter()
            .take(2)
            .map(|node| (node.relative_path.clone(), MAX_HUB_EXCERPT_LINES))
            .collect()
    };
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

    let (context, mut valid_paths, mut valid_citations) = make_context(
        &graph,
        &symbols,
        &cycles,
        &source_excerpts,
        selected_path.as_deref(),
        selected_folder.as_deref(),
        focus_summary.as_deref(),
    );
    let prompt = make_prompt(
        mode.as_str(),
        question,
        selected_path.as_deref(),
        selected_folder.as_deref(),
        focus_summary.as_deref(),
        &context,
    );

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
