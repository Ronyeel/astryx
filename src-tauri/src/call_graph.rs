//! Symbol-level Call Graph queries and Execution Path Tracer commands.
//!
//! Reads the persisted `analysis_calls` and `analysis_symbols` tables in SQLite
//! to compute per-file caller/callee breakdowns, symbol search, shortest
//! point-to-point call chains (`from` -> `to`), and upstream/downstream
//! execution flows — 100% offline in Rust.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::Serialize;
use sqlx::{FromRow, SqlitePool};
use tauri::State;

use crate::{errors::CommandError, path_guard::safe_relative_path, AppState};

const MAX_TRACE_DEPTH: usize = 8;
const MAX_RETURNED_PATHS: usize = 12;
const MAX_SYMBOL_SEARCH_RESULTS: i64 = 25;

#[derive(Clone, Debug, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallEdgeRecord {
    pub caller_path: String,
    pub caller_symbol: String,
    pub callee_path: String,
    pub callee_symbol: String,
    pub line: i64,
}

#[derive(Clone, Debug, FromRow)]
struct SymbolRow {
    name: String,
    kind: String,
    relative_path: String,
    start_line: i64,
    end_line: i64,
    exported: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSymbolCallSummary {
    pub name: String,
    pub kind: String,
    pub start_line: i64,
    pub end_line: i64,
    pub exported: bool,
    pub caller_count: usize,
    pub callee_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileCallGraph {
    pub relative_path: String,
    pub symbols: Vec<FileSymbolCallSummary>,
    pub incoming: Vec<CallEdgeRecord>,
    pub outgoing: Vec<CallEdgeRecord>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolSearchMatch {
    pub relative_path: String,
    pub name: String,
    pub kind: String,
    pub start_line: i64,
    pub exported: bool,
}

#[derive(Clone, Debug, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TraceStep {
    pub path: String,
    pub symbol: String,
    pub line: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionPath {
    pub direction: &'static str,
    pub steps: Vec<TraceStep>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionTraceReport {
    pub from_path: String,
    pub from_symbol: Option<String>,
    pub to_path: Option<String>,
    pub to_symbol: Option<String>,
    pub paths: Vec<ExecutionPath>,
}

async fn verify_analysis_ownership(
    pool: &SqlitePool,
    project_id: &str,
    analysis_id: &str,
) -> Result<(), CommandError> {
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM analyses WHERE id = ? AND project_id = ?)")
            .bind(analysis_id)
            .bind(project_id)
            .fetch_one(pool)
            .await
            .map_err(|error| CommandError::database("verify_analysis_ownership", error))?;
    if !exists {
        return Err(CommandError::analysis_not_found());
    }
    Ok(())
}

/// Fetches top symbol-level call edges touching `relative_path` (used by AI context).
pub async fn calls_for_file(
    pool: &SqlitePool,
    analysis_id: &str,
    relative_path: &str,
    limit: i64,
) -> Result<Vec<CallEdgeRecord>, CommandError> {
    sqlx::query_as::<_, CallEdgeRecord>(
        "SELECT caller_path, caller_symbol, callee_path, callee_symbol, line
         FROM analysis_calls
         WHERE analysis_id = ? AND (caller_path = ? OR callee_path = ?)
         ORDER BY caller_path ASC, line ASC
         LIMIT ?",
    )
    .bind(analysis_id)
    .bind(relative_path)
    .bind(relative_path)
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("calls_for_file", error))
}

#[tauri::command]
pub async fn get_file_call_graph(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    relative_path: String,
) -> Result<FileCallGraph, CommandError> {
    let relative_path = safe_relative_path(&relative_path)
        .map_err(|_| CommandError::unsupported_path())?
        .to_string_lossy()
        .replace('\\', "/");
    verify_analysis_ownership(&state.database, &project_id, &analysis_id).await?;

    let symbol_rows = sqlx::query_as::<_, SymbolRow>(
        "SELECT name, kind, relative_path, start_line, end_line, exported
         FROM analysis_symbols
         WHERE analysis_id = ? AND relative_path = ?
         ORDER BY start_line ASC, name ASC",
    )
    .bind(&analysis_id)
    .bind(&relative_path)
    .fetch_all(&state.database)
    .await
    .map_err(|error| CommandError::database("file_call_graph_symbols", error))?;

    let incoming = sqlx::query_as::<_, CallEdgeRecord>(
        "SELECT caller_path, caller_symbol, callee_path, callee_symbol, line
         FROM analysis_calls
         WHERE analysis_id = ? AND callee_path = ?
         ORDER BY callee_symbol ASC, caller_path ASC, line ASC
         LIMIT 300",
    )
    .bind(&analysis_id)
    .bind(&relative_path)
    .fetch_all(&state.database)
    .await
    .map_err(|error| CommandError::database("file_call_graph_incoming", error))?;

    let outgoing = sqlx::query_as::<_, CallEdgeRecord>(
        "SELECT caller_path, caller_symbol, callee_path, callee_symbol, line
         FROM analysis_calls
         WHERE analysis_id = ? AND caller_path = ?
         ORDER BY caller_symbol ASC, line ASC
         LIMIT 300",
    )
    .bind(&analysis_id)
    .bind(&relative_path)
    .fetch_all(&state.database)
    .await
    .map_err(|error| CommandError::database("file_call_graph_outgoing", error))?;

    let mut caller_counts: HashMap<&str, usize> = HashMap::new();
    for edge in &incoming {
        *caller_counts
            .entry(edge.callee_symbol.as_str())
            .or_insert(0) += 1;
    }
    let mut callee_counts: HashMap<&str, usize> = HashMap::new();
    for edge in &outgoing {
        *callee_counts
            .entry(edge.caller_symbol.as_str())
            .or_insert(0) += 1;
    }

    let symbols = symbol_rows
        .into_iter()
        .map(|row| {
            let caller_count = caller_counts.get(row.name.as_str()).copied().unwrap_or(0);
            let callee_count = callee_counts.get(row.name.as_str()).copied().unwrap_or(0);
            FileSymbolCallSummary {
                name: row.name,
                kind: row.kind,
                start_line: row.start_line,
                end_line: row.end_line,
                exported: row.exported,
                caller_count,
                callee_count,
            }
        })
        .collect();

    Ok(FileCallGraph {
        relative_path,
        symbols,
        incoming,
        outgoing,
    })
}

#[tauri::command]
pub async fn search_analysis_symbols(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    query: String,
) -> Result<Vec<SymbolSearchMatch>, CommandError> {
    verify_analysis_ownership(&state.database, &project_id, &analysis_id).await?;
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let escaped = trimmed
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    let pattern = format!("%{escaped}%");

    let rows = sqlx::query_as::<_, SymbolRow>(
        "SELECT name, kind, relative_path, start_line, end_line, exported
         FROM analysis_symbols
         WHERE analysis_id = ?
           AND (name LIKE ? ESCAPE '\\' OR relative_path LIKE ? ESCAPE '\\')
         ORDER BY exported DESC, length(name) ASC, relative_path ASC
         LIMIT ?",
    )
    .bind(&analysis_id)
    .bind(&pattern)
    .bind(&pattern)
    .bind(MAX_SYMBOL_SEARCH_RESULTS)
    .fetch_all(&state.database)
    .await
    .map_err(|error| CommandError::database("search_analysis_symbols", error))?;

    Ok(rows
        .into_iter()
        .map(|row| SymbolSearchMatch {
            relative_path: row.relative_path,
            name: row.name,
            kind: row.kind,
            start_line: row.start_line,
            exported: row.exported,
        })
        .collect())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn trace_execution_paths(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    from_path: String,
    from_symbol: Option<String>,
    to_path: Option<String>,
    to_symbol: Option<String>,
    max_depth: Option<usize>,
) -> Result<ExecutionTraceReport, CommandError> {
    let from_path = safe_relative_path(&from_path)
        .map_err(|_| CommandError::unsupported_path())?
        .to_string_lossy()
        .replace('\\', "/");
    let to_path = to_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|p| {
            safe_relative_path(p)
                .map(|path| path.to_string_lossy().replace('\\', "/"))
                .map_err(|_| CommandError::unsupported_path())
        })
        .transpose()?;
    let from_symbol = from_symbol
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let to_symbol = to_symbol
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let depth_limit = max_depth.unwrap_or(5).clamp(1, MAX_TRACE_DEPTH);

    verify_analysis_ownership(&state.database, &project_id, &analysis_id).await?;

    let edges = sqlx::query_as::<_, CallEdgeRecord>(
        "SELECT caller_path, caller_symbol, callee_path, callee_symbol, line
         FROM analysis_calls
         WHERE analysis_id = ?",
    )
    .bind(&analysis_id)
    .fetch_all(&state.database)
    .await
    .map_err(|error| CommandError::database("trace_execution_paths", error))?;

    let paths = compute_execution_paths(
        &edges,
        &from_path,
        from_symbol.as_deref(),
        to_path.as_deref(),
        to_symbol.as_deref(),
        depth_limit,
    );

    Ok(ExecutionTraceReport {
        from_path,
        from_symbol,
        to_path,
        to_symbol,
        paths,
    })
}

type NodeKey = (String, String);

pub(crate) fn compute_execution_paths(
    edges: &[CallEdgeRecord],
    from_path: &str,
    from_symbol: Option<&str>,
    to_path: Option<&str>,
    to_symbol: Option<&str>,
    max_depth: usize,
) -> Vec<ExecutionPath> {
    let mut outgoing: HashMap<NodeKey, Vec<(NodeKey, i64)>> = HashMap::new();
    let mut incoming: HashMap<NodeKey, Vec<(NodeKey, i64)>> = HashMap::new();
    let mut start_nodes: HashSet<NodeKey> = HashSet::new();

    for edge in edges {
        let src = (edge.caller_path.clone(), edge.caller_symbol.clone());
        let dst = (edge.callee_path.clone(), edge.callee_symbol.clone());
        if edge.caller_path == from_path
            && from_symbol.map_or(true, |sym| sym == edge.caller_symbol)
        {
            start_nodes.insert(src.clone());
        }
        if edge.callee_path == from_path
            && from_symbol.map_or(true, |sym| sym == edge.callee_symbol)
        {
            start_nodes.insert(dst.clone());
        }
        outgoing
            .entry(src.clone())
            .or_default()
            .push((dst.clone(), edge.line));
        incoming.entry(dst).or_default().push((src, edge.line));
    }

    if let Some(sym) = from_symbol {
        start_nodes.insert((from_path.to_owned(), sym.to_owned()));
    }

    let mut sorted_starts: Vec<NodeKey> = start_nodes.into_iter().collect();
    sorted_starts.sort();

    // Mode 1: Point-to-point shortest paths from `from` -> `to`
    if let Some(target_path) = to_path {
        return trace_point_to_point(&outgoing, &sorted_starts, target_path, to_symbol, max_depth);
    }

    // Mode 2: Automatic downstream + upstream execution flows around `from`
    let mut results = Vec::new();
    results.extend(trace_flows(
        &outgoing,
        &sorted_starts,
        max_depth,
        "downstream",
        6,
    ));
    results.extend(trace_flows(
        &incoming,
        &sorted_starts,
        max_depth,
        "upstream",
        6,
    ));
    results
}

fn trace_point_to_point(
    outgoing: &HashMap<NodeKey, Vec<(NodeKey, i64)>>,
    starts: &[NodeKey],
    to_path: &str,
    to_symbol: Option<&str>,
    max_depth: usize,
) -> Vec<ExecutionPath> {
    let mut found = Vec::new();
    let mut queue: VecDeque<Vec<TraceStep>> = VecDeque::new();

    for (path, symbol) in starts {
        queue.push_back(vec![TraceStep {
            path: path.clone(),
            symbol: symbol.clone(),
            line: None,
        }]);
    }

    while let Some(chain) = queue.pop_front() {
        if found.len() >= MAX_RETURNED_PATHS {
            break;
        }
        let hops = chain.len().saturating_sub(1);
        if hops >= max_depth {
            continue;
        }
        let last = chain.last().expect("chain is non-empty");
        let key = (last.path.clone(), last.symbol.clone());
        let Some(neighbors) = outgoing.get(&key) else {
            continue;
        };
        for ((next_path, next_sym), line) in neighbors {
            if chain
                .iter()
                .any(|step| step.path == *next_path && step.symbol == *next_sym)
            {
                continue;
            }
            let mut next_chain = chain.clone();
            next_chain.push(TraceStep {
                path: next_path.clone(),
                symbol: next_sym.clone(),
                line: Some(*line),
            });
            let matches_target =
                next_path == to_path && to_symbol.map_or(true, |sym| sym == next_sym.as_str());
            if matches_target {
                found.push(ExecutionPath {
                    direction: "trace",
                    steps: next_chain,
                });
                if found.len() >= MAX_RETURNED_PATHS {
                    break;
                }
            } else if next_chain.len().saturating_sub(1) < max_depth {
                queue.push_back(next_chain);
            }
        }
    }

    found
}

fn trace_flows(
    adj: &HashMap<NodeKey, Vec<(NodeKey, i64)>>,
    starts: &[NodeKey],
    max_depth: usize,
    direction: &'static str,
    limit: usize,
) -> Vec<ExecutionPath> {
    let mut flows = Vec::new();
    let mut seen_signatures: HashSet<String> = HashSet::new();

    for (path, symbol) in starts {
        if flows.len() >= limit {
            break;
        }
        let mut stack: Vec<Vec<TraceStep>> = vec![vec![TraceStep {
            path: path.clone(),
            symbol: symbol.clone(),
            line: None,
        }]];

        while let Some(chain) = stack.pop() {
            if flows.len() >= limit {
                break;
            }
            let last = chain.last().expect("chain is non-empty");
            let key = (last.path.clone(), last.symbol.clone());
            let hops = chain.len().saturating_sub(1);
            let next_neighbors: Vec<&(NodeKey, i64)> = adj
                .get(&key)
                .map(|list| {
                    list.iter()
                        .filter(|((p, s), _)| {
                            !chain
                                .iter()
                                .any(|step| step.path == *p && step.symbol == *s)
                        })
                        .take(3)
                        .collect()
                })
                .unwrap_or_default();

            if next_neighbors.is_empty() || hops >= max_depth {
                if hops >= 1 {
                    let ordered = if direction == "upstream" {
                        let mut rev = chain;
                        rev.reverse();
                        rev
                    } else {
                        chain
                    };
                    let sig = ordered
                        .iter()
                        .map(|s| format!("{}::{}", s.path, s.symbol))
                        .collect::<Vec<_>>()
                        .join("->");
                    if seen_signatures.insert(sig) {
                        flows.push(ExecutionPath {
                            direction,
                            steps: ordered,
                        });
                    }
                }
                continue;
            }

            for ((next_path, next_sym), line) in next_neighbors.into_iter().rev() {
                let mut next_chain = chain.clone();
                next_chain.push(TraceStep {
                    path: next_path.clone(),
                    symbol: next_sym.clone(),
                    line: Some(*line),
                });
                stack.push(next_chain);
            }
        }
    }

    flows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn edge(cp: &str, cs: &str, dp: &str, ds: &str, line: i64) -> CallEdgeRecord {
        CallEdgeRecord {
            caller_path: cp.to_owned(),
            caller_symbol: cs.to_owned(),
            callee_path: dp.to_owned(),
            callee_symbol: ds.to_owned(),
            line,
        }
    }

    #[test]
    fn traces_shortest_multi_hop_path_between_two_symbols() {
        let edges = vec![
            edge("src/routes.ts", "handleReq", "src/auth.ts", "checkAuth", 12),
            edge("src/auth.ts", "checkAuth", "src/db.ts", "findUser", 25),
            edge("src/db.ts", "findUser", "src/pool.ts", "query", 9),
        ];

        let paths = compute_execution_paths(
            &edges,
            "src/routes.ts",
            Some("handleReq"),
            Some("src/pool.ts"),
            Some("query"),
            6,
        );
        assert_eq!(paths.len(), 1);
        let symbols: Vec<&str> = paths[0].steps.iter().map(|s| s.symbol.as_str()).collect();
        assert_eq!(symbols, vec!["handleReq", "checkAuth", "findUser", "query"]);
    }

    #[test]
    fn traces_downstream_and_upstream_flows_around_a_symbol() {
        let edges = vec![
            edge("src/routes.ts", "handleReq", "src/auth.ts", "checkAuth", 12),
            edge("src/auth.ts", "checkAuth", "src/db.ts", "findUser", 25),
        ];

        let paths =
            compute_execution_paths(&edges, "src/auth.ts", Some("checkAuth"), None, None, 5);
        assert!(paths.iter().any(|p| p.direction == "downstream"));
        assert!(paths.iter().any(|p| p.direction == "upstream"));
    }
}
