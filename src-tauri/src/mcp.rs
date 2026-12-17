//! Local Model Context Protocol (MCP) stdio server for ASTRYX.
//!
//! Invoked via `astryx-desktop mcp [--db <path>]` so external AI coding agents
//! (Cursor, Claude Code, Codex, Windsurf) can query ASTRYX's indexed SQLite
//! architecture graph, symbol call graph, execution path tracer, and unused-code
//! detector over newline-delimited JSON-RPC 2.0 stdio.

use std::{
    env,
    io::{self, BufRead, Write},
    path::PathBuf,
};

use serde_json::{json, Value};
use sqlx::SqlitePool;

use crate::{
    analysis_store,
    call_graph::{compute_execution_paths, CallEdgeRecord},
    database, dead_code, project_store,
};

const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

pub fn run_mcp_cli(args: &[String]) -> Result<(), String> {
    let db_path = resolve_db_path(args)?;
    tauri::async_runtime::block_on(async move {
        let pool = database::connect(&db_path).await.map_err(|err| {
            format!(
                "Failed to open ASTRYX database at {}: {err}",
                db_path.display()
            )
        })?;
        serve_stdio(&pool).await
    })
}

fn resolve_db_path(args: &[String]) -> Result<PathBuf, String> {
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == "--db" {
            if let Some(path) = iter.next() {
                return Ok(PathBuf::from(path));
            }
            return Err("Missing value after --db".to_owned());
        }
    }

    if let Ok(explicit) = env::var("ASTRYX_DB_PATH") {
        if !explicit.trim().is_empty() {
            return Ok(PathBuf::from(explicit));
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = env::var("HOME") {
            return Ok(PathBuf::from(home)
                .join("Library/Application Support/dev.astryx.desktop/astryx.sqlite3"));
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
            return Ok(PathBuf::from(local_app_data)
                .join("dev.astryx.desktop")
                .join("astryx.sqlite3"));
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(xdg) = env::var("XDG_DATA_HOME") {
            if !xdg.trim().is_empty() {
                return Ok(PathBuf::from(xdg).join("dev.astryx.desktop/astryx.sqlite3"));
            }
        }
        if let Ok(home) = env::var("HOME") {
            return Ok(PathBuf::from(home).join(".local/share/dev.astryx.desktop/astryx.sqlite3"));
        }
    }

    Err("Could not determine default ASTRYX SQLite path; pass --db <path>.".to_owned())
}

async fn serve_stdio(pool: &SqlitePool) -> Result<(), String> {
    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines() {
        let line = line.map_err(|err| format!("stdin read error: {err}"))?;
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(request) = serde_json::from_str::<Value>(trimmed) else {
            let err_resp = jsonrpc_error(Value::Null, -32700, "Parse error");
            write_line(&mut stdout, &err_resp)?;
            continue;
        };

        if let Some(response) = handle_jsonrpc(pool, &request).await {
            write_line(&mut stdout, &response)?;
        }
    }
    Ok(())
}

fn write_line(stdout: &mut io::Stdout, value: &Value) -> Result<(), String> {
    let line = serde_json::to_string(value).map_err(|err| err.to_string())?;
    writeln!(stdout, "{line}").map_err(|err| err.to_string())?;
    stdout.flush().map_err(|err| err.to_string())
}

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn jsonrpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message
        }
    })
}

pub(crate) async fn handle_jsonrpc(pool: &SqlitePool, request: &Value) -> Option<Value> {
    let id = request.get("id").cloned();
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let params = request.get("params").cloned().unwrap_or_else(|| json!({}));

    // Notifications (no `id`) receive no response per JSON-RPC 2.0.
    let id = id?;

    let response = match method {
        "initialize" => jsonrpc_ok(
            id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": "astryx",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        ),
        "ping" => jsonrpc_ok(id, json!({})),
        "tools/list" => jsonrpc_ok(id, json!({ "tools": mcp_tool_definitions() })),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match call_mcp_tool(pool, name, &args).await {
                Ok(payload) => jsonrpc_ok(
                    id,
                    json!({
                        "content": [{
                            "type": "text",
                            "text": serde_json::to_string_pretty(&payload).unwrap_or_default()
                        }]
                    }),
                ),
                Err(message) => jsonrpc_ok(
                    id,
                    json!({
                        "isError": true,
                        "content": [{ "type": "text", "text": message }]
                    }),
                ),
            }
        }
        _ => jsonrpc_error(id, -32601, &format!("Method not found: {method}")),
    };

    Some(response)
}

fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "list_projects",
            "description": "List locally indexed ASTRYX repositories with their projectId and latest analysisId.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "get_architecture_graph",
            "description": "Fetch file dependency nodes, edges, and circular dependencies for an indexed project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" },
                    "focusPath": { "type": "string", "description": "Optional file path to focus neighborhood on." },
                    "folderPath": { "type": "string", "description": "Optional folder prefix to scope to." },
                    "depth": { "type": "integer", "description": "Focus hop depth (default 2)." }
                },
                "required": ["projectId"]
            }
        },
        {
            "name": "search_symbols",
            "description": "Search indexed functions, methods, and classes by name or path fragment.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" },
                    "query": { "type": "string" }
                },
                "required": ["projectId", "query"]
            }
        },
        {
            "name": "get_file_call_graph",
            "description": "Return symbol-level incoming callers and outgoing callees for a specific file.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" },
                    "relativePath": { "type": "string" }
                },
                "required": ["projectId", "relativePath"]
            }
        },
        {
            "name": "trace_execution_paths",
            "description": "Trace shortest function-to-function call chains from a source file/symbol to an optional target file/symbol.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" },
                    "fromPath": { "type": "string" },
                    "fromSymbol": { "type": "string" },
                    "toPath": { "type": "string" },
                    "toSymbol": { "type": "string" },
                    "maxDepth": { "type": "integer" }
                },
                "required": ["projectId", "fromPath"]
            }
        },
        {
            "name": "get_unused_code",
            "description": "Detect unreachable files and unused exports for an indexed project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "projectId": { "type": "string" }
                },
                "required": ["projectId"]
            }
        }
    ])
}

async fn latest_analysis_id(pool: &SqlitePool, project_id: &str) -> Result<String, String> {
    let history = analysis_store::history(pool, project_id)
        .await
        .map_err(|err| err.message.to_owned())?;
    history
        .into_iter()
        .next()
        .map(|item| item.id)
        .ok_or_else(|| "No saved scan exists for that project yet.".to_owned())
}

async fn call_mcp_tool(pool: &SqlitePool, name: &str, args: &Value) -> Result<Value, String> {
    match name {
        "list_projects" => {
            let projects = project_store::list(pool)
                .await
                .map_err(|err| err.message.to_owned())?;
            let mut items = Vec::with_capacity(projects.len());
            for project in projects {
                let latest_id = latest_analysis_id(pool, &project.id).await.ok();
                items.push(json!({
                    "projectId": project.id,
                    "name": project.display_name,
                    "rootPath": project.canonical_path,
                    "latestAnalysisId": latest_id
                }));
            }
            Ok(json!({ "projects": items }))
        }
        "get_architecture_graph" => {
            let project_id = req_str(args, "projectId")?;
            let analysis_id = latest_analysis_id(pool, project_id).await?;
            let focus_path = args.get("focusPath").and_then(Value::as_str);
            let folder_path = args.get("folderPath").and_then(Value::as_str);
            let depth = args
                .get("depth")
                .and_then(Value::as_u64)
                .and_then(|v| usize::try_from(v).ok())
                .unwrap_or(2)
                .clamp(1, 5);
            let graph = analysis_store::graph(
                pool,
                project_id,
                &analysis_id,
                focus_path,
                folder_path,
                200,
                depth,
            )
            .await
            .map_err(|err| err.message.to_owned())?
            .ok_or_else(|| "Analysis snapshot not found.".to_owned())?;
            let cycles = analysis_store::top_cycles(pool, &analysis_id, 12)
                .await
                .unwrap_or_default();
            Ok(json!({ "graph": graph, "cycles": cycles }))
        }
        "search_symbols" => {
            let project_id = req_str(args, "projectId")?;
            let query = req_str(args, "query")?;
            let analysis_id = latest_analysis_id(pool, project_id).await?;
            let escaped = query
                .trim()
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            let pattern = format!("%{escaped}%");
            let rows: Vec<(String, String, String, i64, bool)> = sqlx::query_as(
                "SELECT relative_path, name, kind, start_line, exported
                 FROM analysis_symbols
                 WHERE analysis_id = ?
                   AND (name LIKE ? ESCAPE '\\' OR relative_path LIKE ? ESCAPE '\\')
                 ORDER BY exported DESC, length(name) ASC
                 LIMIT 30",
            )
            .bind(&analysis_id)
            .bind(&pattern)
            .bind(&pattern)
            .fetch_all(pool)
            .await
            .map_err(|_| "Symbol search failed.".to_owned())?;
            let matches: Vec<Value> = rows
                .into_iter()
                .map(|(path, name, kind, line, exported)| {
                    json!({ "path": path, "name": name, "kind": kind, "line": line, "exported": exported })
                })
                .collect();
            Ok(json!({ "symbols": matches }))
        }
        "get_file_call_graph" => {
            let project_id = req_str(args, "projectId")?;
            let relative_path = req_str(args, "relativePath")?;
            let analysis_id = latest_analysis_id(pool, project_id).await?;
            let calls = crate::call_graph::calls_for_file(pool, &analysis_id, relative_path, 120)
                .await
                .map_err(|err| err.message.to_owned())?;
            Ok(json!({ "relativePath": relative_path, "calls": calls }))
        }
        "trace_execution_paths" => {
            let project_id = req_str(args, "projectId")?;
            let from_path = req_str(args, "fromPath")?;
            let from_symbol = args.get("fromSymbol").and_then(Value::as_str);
            let to_path = args.get("toPath").and_then(Value::as_str);
            let to_symbol = args.get("toSymbol").and_then(Value::as_str);
            let max_depth = args
                .get("maxDepth")
                .and_then(Value::as_u64)
                .and_then(|v| usize::try_from(v).ok())
                .unwrap_or(6)
                .clamp(1, 8);
            let analysis_id = latest_analysis_id(pool, project_id).await?;
            let edges = sqlx::query_as::<_, CallEdgeRecord>(
                "SELECT caller_path, caller_symbol, callee_path, callee_symbol, line
                 FROM analysis_calls WHERE analysis_id = ?",
            )
            .bind(&analysis_id)
            .fetch_all(pool)
            .await
            .map_err(|_| "Could not load call edges.".to_owned())?;
            let paths = compute_execution_paths(
                &edges,
                from_path,
                from_symbol,
                to_path,
                to_symbol,
                max_depth,
            );
            Ok(json!({ "paths": paths }))
        }
        "get_unused_code" => {
            let project_id = req_str(args, "projectId")?;
            let analysis_id = latest_analysis_id(pool, project_id).await?;
            let project = project_store::get_validated(pool, project_id)
                .await
                .map_err(|err| err.message.to_owned())?;
            let report = dead_code::compute_dead_code_report(
                pool,
                &project.canonical_path,
                project_id,
                &analysis_id,
            )
            .await
            .map_err(|err| err.message.to_owned())?;
            Ok(serde_json::to_value(report).unwrap_or_else(|_| json!({})))
        }
        _ => Err(format!("Unknown MCP tool: {name}")),
    }
}

fn req_str<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("Missing required parameter: {key}"))
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tempfile::tempdir;

    use super::handle_jsonrpc;
    use crate::database;

    #[tokio::test]
    async fn handles_mcp_initialize_tools_list_and_unknown_method() {
        let dir = tempdir().unwrap();
        let pool = database::connect(&dir.path().join("test.sqlite3"))
            .await
            .unwrap();

        let init = handle_jsonrpc(
            &pool,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
        )
        .await
        .unwrap();
        assert_eq!(init["result"]["serverInfo"]["name"], "astryx");

        let tools = handle_jsonrpc(
            &pool,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
        )
        .await
        .unwrap();
        assert_eq!(tools["result"]["tools"].as_array().unwrap().len(), 6);

        let unknown = handle_jsonrpc(
            &pool,
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "nope" }),
        )
        .await
        .unwrap();
        assert_eq!(unknown["error"]["code"], -32601);
    }
}
