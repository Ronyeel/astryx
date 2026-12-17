//! Bounded read-only tool execution for the AI assistant.
//!
//! Exposes three strictly read-only tools (`search_files`, `read_file_excerpt`,
//! `get_file_neighbors`) scoped exclusively to files recorded in the active
//! saved analysis snapshot.

use std::collections::HashSet;

use serde_json::{json, Value};
use tauri::AppHandle;

use super::{context::SourceExcerpt, emit_ai_activity};
use crate::{
    analysis_store,
    path_guard::{read_project_file_limited, safe_relative_path, ProjectReadError},
    AppState,
};

const MAX_SOURCE_CONTEXT_BYTES: u64 = 64 * 1024;
const MAX_AGENT_TOOL_SOURCE_BYTES: u64 = 24 * 1024;
const MAX_AGENT_TOOL_SOURCE_LINES: usize = 180;
const MAX_AGENT_GRAPH_NODES: usize = 50;
const MAX_AGENT_GRAPH_EDGES: usize = 80;

pub(super) struct AgentToolContext<'a> {
    pub app: &'a AppHandle,
    pub state: &'a AppState,
    pub project_id: &'a str,
    pub analysis_id: &'a str,
    pub project_root: &'a str,
    pub selected_path: Option<&'a str>,
    pub valid_paths: &'a mut HashSet<String>,
    pub valid_citations: &'a mut HashSet<(String, usize)>,
}

pub(super) fn read_source_excerpt(
    root: &str,
    relative_path: &str,
) -> Result<SourceExcerpt, String> {
    read_source_excerpt_limited(root, relative_path, MAX_SOURCE_CONTEXT_BYTES)
}

fn read_source_excerpt_limited(
    root: &str,
    relative_path: &str,
    max_bytes: u64,
) -> Result<SourceExcerpt, String> {
    let (content, truncated) = read_project_file_limited(root, relative_path, max_bytes, false)
        .map_err(|err| match err {
            ProjectReadError::InvalidPath => "The selected file path is invalid.".to_owned(),
            ProjectReadError::Unavailable
            | ProjectReadError::TooLarge
            | ProjectReadError::InvalidUtf8 => {
                "The selected source file could not be read.".to_owned()
            }
        })?;
    Ok(SourceExcerpt {
        path: relative_path.to_owned(),
        content,
        truncated,
    })
}

pub(super) async fn run_agent_tool(
    ctx: &mut AgentToolContext<'_>,
    name: &str,
    args: &Value,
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
            emit_ai_activity(
                ctx.app,
                ctx.project_id,
                ctx.analysis_id,
                true,
                "search",
                Some(query),
                None,
                format!("Searching files for \"{query}\""),
            );
            let files = analysis_store::search_files(
                &ctx.state.database,
                ctx.project_id,
                ctx.analysis_id,
                query,
            )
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
            emit_ai_activity(
                ctx.app,
                ctx.project_id,
                ctx.analysis_id,
                true,
                "read",
                Some(&relative_path),
                Some((1, MAX_AGENT_TOOL_SOURCE_LINES)),
                format!("Reading {relative_path}"),
            );
            if !is_scanned_file(
                &ctx.state.database,
                ctx.project_id,
                ctx.analysis_id,
                &relative_path,
            )
            .await?
            {
                return Err("That file is not part of the current analysis.".to_owned());
            }

            let root = ctx.project_root.to_owned();
            let path = relative_path.clone();
            let excerpt = tauri::async_runtime::spawn_blocking(move || {
                read_source_excerpt_limited(&root, &path, MAX_AGENT_TOOL_SOURCE_BYTES)
            })
            .await
            .map_err(|_| "The scanned source file could not be read.".to_owned())??;

            let start_line = args
                .get("startLine")
                .and_then(Value::as_u64)
                .and_then(|v| usize::try_from(v).ok())
                .unwrap_or(1)
                .max(1);
            let skip_lines = start_line.saturating_sub(1);
            ctx.valid_paths.insert(relative_path.clone());
            let source_lines = excerpt.content.lines().collect::<Vec<_>>();
            let end_line = (skip_lines + MAX_AGENT_TOOL_SOURCE_LINES)
                .min(source_lines.len())
                .max(start_line);
            emit_ai_activity(
                ctx.app,
                ctx.project_id,
                ctx.analysis_id,
                true,
                "read",
                Some(&relative_path),
                Some((start_line, end_line)),
                format!("Scanning {relative_path} (L{start_line}-{end_line})"),
            );
            let truncated = excerpt.truncated || source_lines.len() > end_line;
            let lines = source_lines
                .into_iter()
                .skip(skip_lines)
                .take(MAX_AGENT_TOOL_SOURCE_LINES)
                .enumerate()
                .map(|(index, line)| {
                    let line_number = start_line + index;
                    ctx.valid_citations
                        .insert((relative_path.clone(), line_number));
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
                    ctx.selected_path.map(str::to_owned)
                }
                Some(_) => return Err("The architecture focus path must be a string.".to_owned()),
            };
            emit_ai_activity(
                ctx.app,
                ctx.project_id,
                ctx.analysis_id,
                true,
                "inspect",
                focus_path.as_deref(),
                None,
                match focus_path.as_deref() {
                    Some(path) => format!("Inspecting dependencies of {path}"),
                    None => "Inspecting project architecture".to_owned(),
                },
            );
            if let Some(path) = focus_path.as_deref() {
                if !is_scanned_file(&ctx.state.database, ctx.project_id, ctx.analysis_id, path)
                    .await?
                {
                    return Err("That file is not part of the current analysis.".to_owned());
                }
            }
            let mut graph = analysis_store::graph(
                &ctx.state.database,
                ctx.project_id,
                ctx.analysis_id,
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
                ctx.valid_paths.insert(node.relative_path.clone());
            }
            for edge in &graph.edges {
                ctx.valid_paths.insert(edge.from_path.clone());
                ctx.valid_paths.insert(edge.to_path.clone());
                if let Ok(line) = usize::try_from(edge.line) {
                    ctx.valid_citations.insert((edge.from_path.clone(), line));
                }
            }
            serde_json::to_value(graph)
                .map_err(|_| "The saved architecture could not be serialized.".to_owned())
        }
        _ => Err("That read-only tool is not available.".to_owned()),
    }
}

pub(super) async fn is_scanned_file(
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

pub(super) fn validate_relative_path(path: &str) -> Result<&str, String> {
    safe_relative_path(path).map_err(|_| "The selected file path is invalid.".to_owned())?;
    Ok(path)
}
