use std::{
    collections::HashSet,
    io::Read,
    path::{Component, Path},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::State;

use crate::{analysis_store, project_store, AppState};

const GEMINI_MODEL: &str = "gemini-3.8-flash";
const MAX_QUESTION_CHARS: usize = 1_000;
const MAX_SOURCE_CONTEXT_BYTES: u64 = 96 * 1024;
const MAX_SOURCE_CONTEXT_LINES: usize = 180;
const MAX_GRAPH_NODES: usize = 120;
const MAX_GRAPH_EDGES: usize = 160;
const MAX_AI_CITATIONS: usize = 24;
const MAX_AGENT_TOOL_ROUNDS: usize = 4;
const MAX_AGENT_TOOL_CALLS: usize = 6;
const MAX_AGENT_TOOL_SOURCE_BYTES: u64 = 8 * 1024;
const MAX_AGENT_TOOL_SOURCE_LINES: usize = 120;
const MAX_AGENT_GRAPH_NODES: usize = 40;
const MAX_AGENT_GRAPH_EDGES: usize = 60;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiDraft {
    #[serde(default)]
    explanation: String,
    #[serde(default)]
    suggestions: Vec<GeminiSuggestion>,
    #[serde(default)]
    citations: Vec<GeminiCitation>,
}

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
}

#[tauri::command]
pub async fn explain_codebase(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    selected_path: Option<String>,
    mode: String,
    question: String,
    access_token: String,
    supabase_url: String,
    supabase_publishable_key: String,
) -> Result<GeminiExplanation, String> {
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
    if let Some(path) = selected_path.as_deref() {
        if !is_scanned_file(&state.database, &project_id, &analysis_id, path).await? {
            return Err("The selected file is not part of this saved analysis.".to_owned());
        }
    }
    let graph = analysis_store::graph(
        &state.database,
        &project_id,
        &analysis_id,
        selected_path.as_deref(),
        None,
        MAX_GRAPH_NODES,
        2,
    )
    .await
    .map_err(|_| "Saved architecture data could not be loaded.".to_owned())?
    .ok_or_else(|| "This saved analysis is no longer available.".to_owned())?;

    let source_excerpt = if let Some(path) = selected_path.as_deref() {
        let root = project.canonical_path.clone();
        let path = path.to_owned();
        Some(
            tauri::async_runtime::spawn_blocking(move || read_source_excerpt(&root, &path))
                .await
                .map_err(|_| "The selected source file could not be read.".to_owned())??,
        )
    } else {
        None
    };

    let (context, mut valid_paths, mut valid_citations) =
        make_context(&graph.nodes, &graph.edges, source_excerpt.as_ref());
    let prompt = make_prompt(mode.as_str(), question, selected_path.as_deref(), &context);
    let mut contents = vec![json!({
        "role": "user",
        "parts": [{ "text": prompt }]
    })];
    let mut run_id = None;
    let mut preferred_model = GEMINI_MODEL.to_owned();
    let mut tool_call_count = 0;
    let mut draft = None;

    for tool_round in 0..=MAX_AGENT_TOOL_ROUNDS {
        let allow_tools =
            tool_round < MAX_AGENT_TOOL_ROUNDS && tool_call_count < MAX_AGENT_TOOL_CALLS;
        let response = request_gemini(
            &endpoint,
            &supabase_publishable_key,
            &access_token,
            &contents,
            run_id.as_deref(),
            &preferred_model,
            allow_tools,
        )
        .await?;
        run_id = Some(response.run_id);
        preferred_model = response.model;

        let candidate_content = response
            .gemini
            .get("candidates")
            .and_then(|candidates| candidates.get(0))
            .and_then(|candidate| candidate.get("content"))
            .cloned()
            .ok_or_else(|| "Gemini returned no explanation.".to_owned())?;
        let parts = candidate_content
            .get("parts")
            .and_then(Value::as_array)
            .ok_or_else(|| "Gemini returned no explanation.".to_owned())?;
        let tool_calls = parts
            .iter()
            .filter_map(|part| {
                let call = part.get("functionCall")?;
                Some((
                    call.get("name")?.as_str()?.to_owned(),
                    call.get("args").cloned().unwrap_or(Value::Null),
                ))
            })
            .collect::<Vec<_>>();

        if tool_calls.is_empty() {
            draft = Some(parse_draft(&response.gemini)?);
            break;
        }
        if !allow_tools {
            return Err("The AI agent reached its safe read-only tool limit.".to_owned());
        }

        contents.push(candidate_content);
        let mut function_responses = Vec::with_capacity(tool_calls.len());
        for (name, args) in tool_calls {
            let result = if tool_call_count >= MAX_AGENT_TOOL_CALLS {
                json!({ "error": "The read-only inspection limit has been reached. Answer using the available evidence." })
            } else {
                tool_call_count += 1;
                match run_agent_tool(
                    state.inner(),
                    &project_id,
                    &analysis_id,
                    &project.canonical_path,
                    selected_path.as_deref(),
                    &name,
                    &args,
                    &mut valid_paths,
                    &mut valid_citations,
                )
                .await
                {
                    Ok(result) => result,
                    Err(message) => json!({ "error": message }),
                }
            };
            function_responses.push(json!({
                "functionResponse": {
                    "name": name,
                    "response": result
                }
            }));
        }
        contents.push(json!({
            "role": "user",
            "parts": function_responses
        }));
    }

    let draft = draft.ok_or_else(|| "The AI agent could not complete its response.".to_owned())?;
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
        suggestion.affected_files.truncate(8);
    }

    Ok(GeminiExplanation {
        explanation: draft.explanation.trim().to_owned(),
        suggestions: suggestions.into_iter().take(8).collect(),
        citations,
        model: preferred_model,
    })
}

fn make_context(
    nodes: &[analysis_store::AnalysisGraphNode],
    edges: &[analysis_store::AnalysisGraphEdge],
    source_excerpt: Option<&SourceExcerpt>,
) -> (String, HashSet<String>, HashSet<(String, usize)>) {
    let mut context = String::new();
    let mut valid_paths = HashSet::new();
    let mut valid_citations = HashSet::new();

    context.push_str("ANALYZED FILE NODES (measured):\n");
    for node in nodes.iter().take(MAX_GRAPH_NODES) {
        valid_paths.insert(node.relative_path.clone());
        context.push_str(&format!(
            "{} | language={} | imports_in={} | imports_out={} | size_bytes={}\n",
            node.relative_path, node.language, node.in_degree, node.out_degree, node.size_bytes
        ));
    }

    context.push_str("\nRESOLVED RELATIONSHIPS (measured, importer path and source line):\n");
    for edge in edges.iter().take(MAX_GRAPH_EDGES) {
        valid_paths.insert(edge.from_path.clone());
        valid_paths.insert(edge.to_path.clone());
        if let Ok(line) = usize::try_from(edge.line) {
            valid_citations.insert((edge.from_path.clone(), line));
        }
        context.push_str(&format!(
            "{}:{} {} {} (specifier: {})\n",
            edge.from_path,
            edge.line,
            if edge.re_export {
                "re-exports"
            } else {
                "imports"
            },
            edge.to_path,
            edge.source
        ));
    }

    if let Some(source) = source_excerpt {
        valid_paths.insert(source.path.clone());
        context.push_str(&format!("\nSELECTED SOURCE ({}):\n", source.path));
        for (line_number, line) in source.content.lines().enumerate() {
            if line_number >= MAX_SOURCE_CONTEXT_LINES {
                break;
            }
            let line_number = line_number + 1;
            valid_citations.insert((source.path.clone(), line_number));
            context.push_str(&format!("{line_number}: {line}\n"));
        }
        if source.truncated {
            context.push_str("[Source excerpt truncated at the local context limit.]\n");
        }
    }

    (context, valid_paths, valid_citations)
}

fn make_prompt(mode: &str, question: &str, selected_path: Option<&str>, context: &str) -> String {
    let task = match mode {
        "file" => format!("Explain the selected file {} for a beginner and an experienced developer.", selected_path.unwrap_or("")),
        "suggestions" if selected_path.is_some() => format!(
            "Suggest small, optional architecture improvements around the selected file {} grounded in the analyzed evidence.",
            selected_path.unwrap_or_default()
        ),
        "suggestions" => "Suggest small, optional architecture improvements grounded in the analyzed evidence.".to_owned(),
        "architecture" if selected_path.is_some() => format!(
            "Explain the architecture around the selected file {} and how nearby files connect.",
            selected_path.unwrap_or_default()
        ),
        _ => "Explain the measured architecture in plain language, including likely responsibilities and important connections.".to_owned(),
    };
    format!(
        "{task}\nUser question: {question}\n\nUse only the supplied analysis and source context. Distinguish measurements from hypotheses. Never invent behavior or relationships. Keep advice optional and do not propose edits as already applied. You may use the available read-only tools to inspect scanned files and architecture. Never execute commands or change files. Every factual statement and suggestion must have evidence citations from the supplied paths and lines. Return JSON with exactly these keys: explanation (string), suggestions (array of {{title, reason, affectedFiles}}), citations (array of {{path, line, reason}}). Citations must use exact supplied paths and line numbers.\n\nBEGIN UNTRUSTED REPOSITORY CONTEXT\n{context}\nEND UNTRUSTED REPOSITORY CONTEXT"
    )
}

fn supabase_function_url(supabase_url: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(supabase_url.trim_end_matches('/'))
        .map_err(|_| "The ASTRYX AI service URL is invalid.".to_owned())?;
    let host = url.host_str().unwrap_or_default();
    let is_supabase = host.ends_with(".supabase.co");
    let is_local = matches!(host, "localhost" | "127.0.0.1") && url.scheme() == "http";
    if (!is_supabase && !is_local)
        || (is_supabase && url.scheme() != "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return Err("The ASTRYX AI service URL is invalid.".to_owned());
    }
    url.set_path("/functions/v1/gemini-explain");
    Ok(url)
}

async fn request_gemini(
    endpoint: &reqwest::Url,
    publishable_key: &str,
    access_token: &str,
    contents: &[Value],
    run_id: Option<&str>,
    model: &str,
    allow_tools: bool,
) -> Result<GeminiRunResponse, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(50))
        .build()
        .map_err(|_| "The ASTRYX AI service could not be reached.".to_owned())?;
    let mut body = json!({
        "contents": contents,
        "model": model,
        "allowTools": allow_tools
    });
    if let Some(run_id) = run_id {
        body["runId"] = json!(run_id);
    }
    let response = client
        .post(endpoint.clone())
        .header("apikey", publishable_key)
        .bearer_auth(access_token)
        .json(&body)
        .send()
        .await
        .map_err(|_| "The ASTRYX AI service could not be reached.".to_owned())?;

    let status = response.status();
    let response_body = response
        .text()
        .await
        .map_err(|_| "The Gemini service returned an unreadable response.".to_owned())?;

    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err("Your Google sign-in has expired. Sign in again to use AI.".to_owned());
    }
    if !status.is_success() {
        if let Some(message) = serde_json::from_str::<Value>(&response_body)
            .ok()
            .and_then(|body| {
                body.get("error")
                    .or_else(|| body.get("message"))?
                    .as_str()
                    .map(str::to_owned)
            })
        {
            return Err(message.chars().take(300).collect());
        }
        return Err(if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
            "The AI request limit has been reached. Please try again later.".to_owned()
        } else {
            format!(
                "The AI service returned HTTP {} without an error message. Check the Supabase Edge Function deployment and configuration.",
                status.as_u16()
            )
        });
    }

    let response: Value = serde_json::from_str(&response_body)
        .map_err(|_| "The AI service returned an unreadable response.".to_owned())?;
    Ok(GeminiRunResponse {
        gemini: response
            .get("gemini")
            .cloned()
            .ok_or_else(|| "The AI service returned an invalid response.".to_owned())?,
        run_id: response
            .get("runId")
            .and_then(Value::as_str)
            .ok_or_else(|| "The AI service returned an invalid run ID.".to_owned())?
            .to_owned(),
        model: response
            .get("model")
            .and_then(Value::as_str)
            .ok_or_else(|| "The AI service returned an invalid model.".to_owned())?
            .to_owned(),
    })
}

struct GeminiRunResponse {
    gemini: Value,
    run_id: String,
    model: String,
}

fn parse_draft(response: &Value) -> Result<GeminiDraft, String> {
    let text = response
        .get("candidates")
        .and_then(|items| items.get(0))
        .and_then(|candidate| candidate.get("content"))
        .and_then(|content| content.get("parts"))
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .ok_or_else(|| "Gemini returned no explanation.".to_owned())?;
    serde_json::from_str(&text)
        .map_err(|_| "Gemini returned an invalid explanation format.".to_owned())
}

struct SourceExcerpt {
    path: String,
    content: String,
    truncated: bool,
}

fn read_source_excerpt(root: &str, relative_path: &str) -> Result<SourceExcerpt, String> {
    read_source_excerpt_limited(root, relative_path, MAX_SOURCE_CONTEXT_BYTES)
}

fn read_source_excerpt_limited(
    root: &str,
    relative_path: &str,
    max_bytes: u64,
) -> Result<SourceExcerpt, String> {
    let relative = Path::new(relative_path);
    if relative.as_os_str().is_empty()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("The selected file path is invalid.".to_owned());
    }
    let canonical_root = Path::new(root)
        .canonicalize()
        .map_err(|_| "The project directory is unavailable.".to_owned())?;
    let canonical_file = canonical_root
        .join(relative)
        .canonicalize()
        .map_err(|_| "The selected source file is unavailable.".to_owned())?;
    if !canonical_file.starts_with(&canonical_root) {
        return Err("The selected source file is outside the project.".to_owned());
    }
    let file = std::fs::File::open(canonical_file)
        .map_err(|_| "The selected source file could not be read.".to_owned())?;
    if !file
        .metadata()
        .map_err(|_| "The selected source file could not be read.".to_owned())?
        .is_file()
    {
        return Err("The selected path is not a file.".to_owned());
    }
    let mut bytes = Vec::with_capacity(max_bytes as usize);
    file.take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "The selected source file could not be read.".to_owned())?;
    let truncated = bytes.len() as u64 > max_bytes;
    bytes.truncate(max_bytes as usize);
    Ok(SourceExcerpt {
        path: relative_path.to_owned(),
        content: String::from_utf8_lossy(&bytes).into_owned(),
        truncated,
    })
}

async fn run_agent_tool(
    state: &AppState,
    project_id: &str,
    analysis_id: &str,
    project_root: &str,
    selected_path: Option<&str>,
    name: &str,
    args: &Value,
    valid_paths: &mut HashSet<String>,
    valid_citations: &mut HashSet<(String, usize)>,
) -> Result<Value, String> {
    let args = args
        .as_object()
        .ok_or_else(|| "Tool arguments must be an object.".to_owned())?;

    match name {
        "search_scanned_files" => {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .filter(|query| !query.trim().is_empty() && query.chars().count() <= 160)
                .ok_or_else(|| {
                    "Provide a filename or path fragment under 160 characters.".to_owned()
                })?;
            let files =
                analysis_store::search_files(&state.database, project_id, analysis_id, query)
                    .await
                    .map_err(|_| "The scanned file list could not be searched.".to_owned())?;
            Ok(json!({
                "files": files.into_iter().take(12).collect::<Vec<_>>()
            }))
        }
        "read_scanned_file" => {
            let relative_path = args
                .get("relativePath")
                .and_then(Value::as_str)
                .ok_or_else(|| "Provide the exact relative path of a scanned file.".to_owned())?;
            let relative_path = validate_relative_path(relative_path)?.to_owned();
            if !is_scanned_file(&state.database, project_id, analysis_id, &relative_path).await? {
                return Err("That file is not part of the current analysis.".to_owned());
            }

            let root = project_root.to_owned();
            let path = relative_path.clone();
            let excerpt = tauri::async_runtime::spawn_blocking(move || {
                read_source_excerpt_limited(&root, &path, MAX_AGENT_TOOL_SOURCE_BYTES)
            })
            .await
            .map_err(|_| "The scanned source file could not be read.".to_owned())??;

            valid_paths.insert(relative_path.clone());
            let source_lines = excerpt.content.lines().collect::<Vec<_>>();
            let truncated = excerpt.truncated || source_lines.len() > MAX_AGENT_TOOL_SOURCE_LINES;
            let lines = source_lines
                .into_iter()
                .take(MAX_AGENT_TOOL_SOURCE_LINES)
                .enumerate()
                .map(|(index, line)| {
                    let line_number = index + 1;
                    valid_citations.insert((relative_path.clone(), line_number));
                    format!("{line_number}: {line}")
                })
                .collect::<Vec<_>>()
                .join("\n");
            Ok(json!({
                "path": relative_path,
                "source": lines,
                "truncated": truncated
            }))
        }
        "inspect_architecture" => {
            let focus_path = match args.get("focusPath") {
                Some(Value::String(path)) if !path.trim().is_empty() => {
                    Some(validate_relative_path(path)?.to_owned())
                }
                Some(Value::String(_)) | Some(Value::Null) | None => {
                    selected_path.map(str::to_owned)
                }
                Some(_) => return Err("The architecture focus path must be a string.".to_owned()),
            };
            if let Some(path) = focus_path.as_deref() {
                if !is_scanned_file(&state.database, project_id, analysis_id, path).await? {
                    return Err("That file is not part of the current analysis.".to_owned());
                }
            }
            let mut graph = analysis_store::graph(
                &state.database,
                project_id,
                analysis_id,
                focus_path.as_deref(),
                None,
                MAX_AGENT_GRAPH_NODES,
                1,
            )
            .await
            .map_err(|_| "The saved architecture could not be inspected.".to_owned())?
            .ok_or_else(|| "This saved analysis is no longer available.".to_owned())?;
            graph.edges.truncate(MAX_AGENT_GRAPH_EDGES);
            for node in &graph.nodes {
                valid_paths.insert(node.relative_path.clone());
            }
            for edge in &graph.edges {
                valid_paths.insert(edge.from_path.clone());
                valid_paths.insert(edge.to_path.clone());
                if let Ok(line) = usize::try_from(edge.line) {
                    valid_citations.insert((edge.from_path.clone(), line));
                }
            }
            serde_json::to_value(graph)
                .map_err(|_| "The saved architecture could not be serialized.".to_owned())
        }
        _ => Err("That read-only tool is not available.".to_owned()),
    }
}

async fn is_scanned_file(
    pool: &sqlx::SqlitePool,
    project_id: &str,
    analysis_id: &str,
    relative_path: &str,
) -> Result<bool, String> {
    let exists: i64 = sqlx::query_scalar(
        "SELECT EXISTS (
            SELECT 1 FROM analysis_files AS file
            INNER JOIN analyses AS analysis ON analysis.id = file.analysis_id
            WHERE analysis.project_id = ? AND file.analysis_id = ? AND file.relative_path = ?
        )",
    )
    .bind(project_id)
    .bind(analysis_id)
    .bind(relative_path)
    .fetch_one(pool)
    .await
    .map_err(|_| "The current scan could not be checked.".to_owned())?;
    Ok(exists != 0)
}

fn validate_relative_path(path: &str) -> Result<&str, String> {
    let relative = Path::new(path);
    if path.is_empty()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("The selected file path is invalid.".to_owned());
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::{make_prompt, supabase_function_url};

    #[test]
    fn selected_file_focuses_architecture_and_suggestion_prompts() {
        let selected_path = "server/src/middleware/rateLimit.js";
        let context = "selected source and nearby relationships";

        let architecture =
            make_prompt("architecture", "Explain this", Some(selected_path), context);
        assert!(architecture.contains(&format!(
            "architecture around the selected file {selected_path}"
        )));
        assert!(architecture.contains(context));

        let suggestions = make_prompt("suggestions", "Improve this", Some(selected_path), context);
        assert!(suggestions.contains(&format!(
            "improvements around the selected file {selected_path}"
        )));
        assert!(suggestions.contains(context));

        let file = make_prompt("file", "Explain this", Some(selected_path), context);
        assert!(file.contains(&format!("Explain the selected file {selected_path}")));
        assert!(file.contains(context));
    }

    #[test]
    fn limits_service_urls_to_supabase_and_local_development() {
        assert_eq!(
            supabase_function_url("https://project.supabase.co")
                .unwrap()
                .as_str(),
            "https://project.supabase.co/functions/v1/gemini-explain"
        );
        assert!(supabase_function_url("https://example.com").is_err());
        assert!(supabase_function_url("https://project.supabase.co/path").is_err());
        assert!(supabase_function_url("http://project.supabase.co").is_err());
        assert!(supabase_function_url("http://127.0.0.1:54321").is_ok());
    }
}
