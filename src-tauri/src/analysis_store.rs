use std::collections::HashMap;

use serde::Serialize;
use sqlx::{sqlite::Sqlite, FromRow, QueryBuilder, SqlitePool};
use uuid::Uuid;

use crate::errors::CommandError;

const BATCH_SIZE: usize = 500;
const HISTORY_LIMIT: i64 = 20;

#[derive(Clone, Debug, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisHistoryItem {
    pub id: String,
    pub project_id: String,
    pub engine_version: String,
    pub status: String,
    pub source_file_count: i64,
    pub parsed_file_count: i64,
    pub files_unavailable: i64,
    pub files_timed_out: i64,
    pub files_skipped_by_limit: i64,
    pub symbol_count: i64,
    pub import_count: i64,
    pub internal_dependency_count: i64,
    pub external_import_count: i64,
    pub unresolved_import_count: i64,
    pub cycle_count: i64,
    pub files_with_errors: i64,
    pub oversized_file_count: i64,
    pub sensitive_file_count: i64,
    pub symlink_count: i64,
    pub inaccessible_entry_count: i64,
    pub visited_directory_count: i64,
    pub total_source_bytes: i64,
    pub created_at: String,
}

#[derive(Clone, Debug, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisFileItem {
    pub relative_path: String,
    pub language: String,
    pub size_bytes: i64,
    pub parse_eligible: bool,
}

#[derive(Clone, Debug, FromRow)]
pub struct AnalysisSymbolItem {
    pub name: String,
    pub kind: String,
    pub relative_path: String,
    pub start_line: i64,
    pub end_line: i64,
    pub exported: bool,
}

#[derive(Clone, Debug, FromRow)]
pub struct AnalysisImportItem {
    pub source: String,
    pub relative_path: String,
    pub line: i64,
    pub re_export: bool,
    pub resolution: String,
    pub target_path: Option<String>,
}

#[derive(Clone, Debug, FromRow)]
pub struct AnalysisEdgeItem {
    pub from_path: String,
    pub to_path: String,
    pub source: String,
    pub line: i64,
}

#[derive(Clone, Debug)]
pub struct AnalysisSnapshot {
    pub record: AnalysisHistoryItem,
    pub files: Vec<AnalysisFileItem>,
    pub symbols: Vec<AnalysisSymbolItem>,
    pub imports: Vec<AnalysisImportItem>,
    pub edges: Vec<AnalysisEdgeItem>,
    pub circular_groups: Vec<Vec<String>>,
}

#[derive(Clone, Debug, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisGraphNode {
    pub relative_path: String,
    pub language: String,
    pub size_bytes: i64,
    pub in_degree: i64,
    pub out_degree: i64,
}

#[derive(Clone, Debug, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisGraphEdge {
    pub from_path: String,
    pub to_path: String,
    pub source: String,
    pub line: i64,
    pub re_export: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisGraphSnapshot {
    pub total_nodes: i64,
    pub total_edges: i64,
    pub nodes: Vec<AnalysisGraphNode>,
    pub edges: Vec<AnalysisGraphEdge>,
    pub focus_path: Option<String>,
}

#[derive(FromRow)]
struct CycleMemberRow {
    group_index: i64,
    relative_path: String,
}

pub async fn save(
    pool: &SqlitePool,
    project_id: &str,
    engine_version: &str,
    report: &analysis_core::analyzer::AnalysisReport,
) -> Result<AnalysisHistoryItem, CommandError> {
    let id = Uuid::new_v4().to_string();
    let status = if report.stats.cancelled {
        "cancelled"
    } else if report.stats.truncated {
        "limited"
    } else {
        "complete"
    };
    let mut transaction = pool
        .begin()
        .await
        .map_err(|error| CommandError::database("save_analysis", error))?;

    let record = sqlx::query_as::<_, AnalysisHistoryItem>(
        "INSERT INTO analyses (
            id, project_id, engine_version, status, source_file_count, parsed_file_count,
            files_unavailable, files_timed_out, files_skipped_by_limit, symbol_count,
            import_count, internal_dependency_count, external_import_count,
            unresolved_import_count, cycle_count, files_with_errors, oversized_file_count,
            sensitive_file_count, symlink_count, inaccessible_entry_count,
            visited_directory_count, total_source_bytes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        RETURNING id, project_id, engine_version, status, source_file_count, parsed_file_count,
            files_unavailable, files_timed_out, files_skipped_by_limit,
            symbol_count, import_count, internal_dependency_count, external_import_count,
            unresolved_import_count, cycle_count, files_with_errors, oversized_file_count,
            sensitive_file_count, symlink_count, inaccessible_entry_count,
            visited_directory_count, total_source_bytes, created_at",
    )
    .bind(&id)
    .bind(project_id)
    .bind(engine_version)
    .bind(status)
    .bind(to_i64(report.scan_stats.source_files))
    .bind(to_i64(report.stats.files_analyzed))
    .bind(to_i64(report.stats.files_unavailable))
    .bind(to_i64(report.stats.files_timed_out))
    .bind(to_i64(report.stats.files_skipped_by_limit))
    .bind(to_i64(report.stats.symbols_found))
    .bind(to_i64(report.stats.imports_found))
    .bind(to_i64(report.dependencies.stats.internal_dependencies))
    .bind(to_i64(report.dependencies.stats.external_imports))
    .bind(to_i64(report.dependencies.stats.unresolved_local_imports))
    .bind(to_i64(report.dependencies.stats.circular_dependency_groups))
    .bind(to_i64(report.stats.files_with_syntax_errors))
    .bind(to_i64(report.scan_stats.oversized_files))
    .bind(to_i64(report.scan_stats.sensitive_files))
    .bind(to_i64(report.scan_stats.symlinks_skipped))
    .bind(to_i64(report.scan_stats.inaccessible_entries))
    .bind(to_i64(report.scan_stats.visited_directories))
    .bind(to_i64(report.scan_stats.total_source_bytes))
    .fetch_one(&mut *transaction)
    .await
    .map_err(|error| CommandError::database("save_analysis", error))?;

    let mut degrees = HashMap::<&str, (i64, i64)>::new();
    for import in &report.dependencies.imports {
        if import.resolution == analysis_core::dependency::ImportResolution::Internal {
            if let Some(target_path) = import.target_path.as_deref() {
                degrees.entry(import.relative_path.as_str()).or_default().1 += 1;
                degrees.entry(target_path).or_default().0 += 1;
            }
        }
    }

    for batch in report.files.chunks(BATCH_SIZE) {
        let mut query = QueryBuilder::<Sqlite>::new(
            "INSERT INTO analysis_files (analysis_id, relative_path, language, size_bytes, parse_eligible, in_degree, out_degree) ",
        );
        query.push_values(batch, |mut row, file| {
            let (in_degree, out_degree) = degrees
                .get(file.relative_path.as_str())
                .copied()
                .unwrap_or((0, 0));
            row.push_bind(&id)
                .push_bind(&file.relative_path)
                .push_bind(file.language.as_str())
                .push_bind(to_i64(file.size_bytes))
                .push_bind(file.parse_eligible)
                .push_bind(in_degree)
                .push_bind(out_degree);
        });
        query
            .build()
            .execute(&mut *transaction)
            .await
            .map_err(|error| CommandError::database("save_analysis_files", error))?;
    }

    for batch in report.symbols.chunks(BATCH_SIZE) {
        let mut query = QueryBuilder::<Sqlite>::new(
            "INSERT INTO analysis_symbols (analysis_id, relative_path, name, kind, start_line, end_line, exported) ",
        );
        query.push_values(batch, |mut row, symbol| {
            row.push_bind(&id)
                .push_bind(&symbol.relative_path)
                .push_bind(&symbol.name)
                .push_bind(symbol.kind.as_str())
                .push_bind(to_i64(symbol.start_line))
                .push_bind(to_i64(symbol.end_line))
                .push_bind(symbol.exported);
        });
        query
            .build()
            .execute(&mut *transaction)
            .await
            .map_err(|error| CommandError::database("save_analysis_symbols", error))?;
    }

    for batch in report.dependencies.imports.chunks(BATCH_SIZE) {
        let mut query = QueryBuilder::<Sqlite>::new(
            "INSERT INTO analysis_imports (analysis_id, relative_path, source, line, re_export, resolution, target_path) ",
        );
        query.push_values(batch, |mut row, import| {
            row.push_bind(&id)
                .push_bind(&import.relative_path)
                .push_bind(&import.source)
                .push_bind(to_i64(import.line))
                .push_bind(import.re_export)
                .push_bind(import.resolution.as_str())
                .push_bind(&import.target_path);
        });
        query
            .build()
            .execute(&mut *transaction)
            .await
            .map_err(|error| CommandError::database("save_analysis_imports", error))?;
    }

    for (group_index, group) in report.dependencies.circular_groups.iter().enumerate() {
        let cycle_id: i64 = sqlx::query_scalar(
            "INSERT INTO analysis_cycles (analysis_id, group_index) VALUES (?, ?) RETURNING id",
        )
        .bind(&id)
        .bind(to_i64(group_index))
        .fetch_one(&mut *transaction)
        .await
        .map_err(|error| CommandError::database("save_analysis_cycles", error))?;

        for (batch_index, batch) in group.files.chunks(BATCH_SIZE).enumerate() {
            let base_position = batch_index.saturating_mul(BATCH_SIZE);
            let mut query = QueryBuilder::<Sqlite>::new(
                "INSERT INTO analysis_cycle_members (cycle_id, position, relative_path) ",
            );
            query.push_values(batch.iter().enumerate(), |mut row, (offset, path)| {
                row.push_bind(cycle_id)
                    .push_bind(to_i64(base_position.saturating_add(offset)))
                    .push_bind(path);
            });
            query
                .build()
                .execute(&mut *transaction)
                .await
                .map_err(|error| CommandError::database("save_analysis_cycle_members", error))?;
        }
    }

    for batch in report.calls.chunks(BATCH_SIZE) {
        let mut query = QueryBuilder::<Sqlite>::new(
            "INSERT INTO analysis_calls (analysis_id, caller_path, caller_symbol, callee_path, callee_symbol, line) ",
        );
        query.push_values(batch, |mut row, call| {
            row.push_bind(&id)
                .push_bind(&call.caller_path)
                .push_bind(&call.caller_symbol)
                .push_bind(&call.callee_path)
                .push_bind(&call.callee_symbol)
                .push_bind(to_i64(call.line));
        });
        query
            .build()
            .execute(&mut *transaction)
            .await
            .map_err(|error| CommandError::database("save_analysis_calls", error))?;
    }

    transaction
        .commit()
        .await
        .map_err(|error| CommandError::database("commit_analysis", error))?;
    Ok(record)
}

pub async fn history(
    pool: &SqlitePool,
    project_id: &str,
) -> Result<Vec<AnalysisHistoryItem>, CommandError> {
    sqlx::query_as::<_, AnalysisHistoryItem>(
        "SELECT id, project_id, engine_version, status, source_file_count, parsed_file_count,
            files_unavailable, files_timed_out, files_skipped_by_limit,
            symbol_count, import_count, internal_dependency_count, external_import_count,
            unresolved_import_count, cycle_count, files_with_errors, oversized_file_count,
            sensitive_file_count, symlink_count, inaccessible_entry_count,
            visited_directory_count, total_source_bytes, created_at
         FROM analyses WHERE project_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
    )
    .bind(project_id)
    .bind(HISTORY_LIMIT)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("analysis_history", error))
}

pub async fn load(
    pool: &SqlitePool,
    project_id: &str,
    analysis_id: &str,
) -> Result<Option<AnalysisSnapshot>, CommandError> {
    let Some(record) = sqlx::query_as::<_, AnalysisHistoryItem>(
        "SELECT id, project_id, engine_version, status, source_file_count, parsed_file_count,
            files_unavailable, files_timed_out, files_skipped_by_limit,
            symbol_count, import_count, internal_dependency_count, external_import_count,
            unresolved_import_count, cycle_count, files_with_errors, oversized_file_count,
            sensitive_file_count, symlink_count, inaccessible_entry_count,
            visited_directory_count, total_source_bytes, created_at
         FROM analyses WHERE project_id = ? AND id = ?",
    )
    .bind(project_id)
    .bind(analysis_id)
    .fetch_optional(pool)
    .await
    .map_err(|error| CommandError::database("get_analysis", error))?
    else {
        return Ok(None);
    };

    let files = sqlx::query_as::<_, AnalysisFileItem>(
        "SELECT relative_path, language, size_bytes, parse_eligible
         FROM analysis_files WHERE analysis_id = ? ORDER BY relative_path LIMIT 40",
    )
    .bind(analysis_id)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("get_analysis_files", error))?;

    let symbols = sqlx::query_as::<_, AnalysisSymbolItem>(
        "SELECT name, kind, relative_path, start_line, end_line, exported
         FROM analysis_symbols WHERE analysis_id = ? ORDER BY relative_path, start_line, name LIMIT 100",
    )
    .bind(analysis_id)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("get_analysis_symbols", error))?;

    let imports = sqlx::query_as::<_, AnalysisImportItem>(
        "SELECT source, relative_path, line, re_export, resolution, target_path
         FROM analysis_imports WHERE analysis_id = ? ORDER BY relative_path, line, id LIMIT 50",
    )
    .bind(analysis_id)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("get_analysis_imports", error))?;

    let edges = sqlx::query_as::<_, AnalysisEdgeItem>(
        "SELECT relative_path AS from_path, target_path AS to_path, source, line
         FROM analysis_imports WHERE analysis_id = ? AND resolution = 'internal'
         ORDER BY relative_path, line, id LIMIT 100",
    )
    .bind(analysis_id)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("get_analysis_edges", error))?;

    let cycle_members = sqlx::query_as::<_, CycleMemberRow>(
        "SELECT cycle.group_index, member.relative_path
         FROM analysis_cycles AS cycle
         JOIN analysis_cycle_members AS member ON member.cycle_id = cycle.id
         WHERE cycle.analysis_id = ? AND cycle.group_index < 20
         ORDER BY cycle.group_index, member.position",
    )
    .bind(analysis_id)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("get_analysis_cycles", error))?;

    let mut circular_groups = Vec::<Vec<String>>::new();
    for member in cycle_members {
        let Ok(group_index) = usize::try_from(member.group_index) else {
            continue;
        };
        if group_index >= 20 {
            continue;
        }
        while circular_groups.len() <= group_index {
            circular_groups.push(Vec::new());
        }
        circular_groups[group_index].push(member.relative_path);
    }

    Ok(Some(AnalysisSnapshot {
        record,
        files,
        symbols,
        imports,
        edges,
        circular_groups,
    }))
}

pub async fn graph(
    pool: &SqlitePool,
    project_id: &str,
    analysis_id: &str,
    focus_path: Option<&str>,
    folder_path: Option<&str>,
    node_limit: usize,
    focus_depth: usize,
) -> Result<Option<AnalysisGraphSnapshot>, CommandError> {
    let record = sqlx::query_as::<_, (i64, i64)>(
        "SELECT source_file_count, internal_dependency_count
         FROM analyses WHERE project_id = ? AND id = ?",
    )
    .bind(project_id)
    .bind(analysis_id)
    .fetch_optional(pool)
    .await
    .map_err(|error| CommandError::database("analysis_graph_counts", error))?;
    let Some((mut total_nodes, mut total_edges)) = record else {
        return Ok(None);
    };

    if focus_path.is_none() {
        if let Some(folder_path) = folder_path {
            total_nodes = sqlx::query_scalar(
                "SELECT COUNT(*) FROM analysis_files
                 WHERE analysis_id = ?
                   AND relative_path >= (? || '/') AND relative_path < (? || '0')",
            )
            .bind(analysis_id)
            .bind(folder_path)
            .bind(folder_path)
            .fetch_one(pool)
            .await
            .map_err(|error| CommandError::database("analysis_folder_counts", error))?;
            total_edges = sqlx::query_scalar(
                "SELECT COUNT(*) FROM analysis_imports
                 WHERE analysis_id = ? AND resolution = 'internal'
                   AND relative_path >= (? || '/') AND relative_path < (? || '0')
                   AND target_path >= (? || '/') AND target_path < (? || '0')",
            )
            .bind(analysis_id)
            .bind(folder_path)
            .bind(folder_path)
            .bind(folder_path)
            .bind(folder_path)
            .fetch_one(pool)
            .await
            .map_err(|error| CommandError::database("analysis_folder_edges", error))?;
        }
    }

    let limit = i64::try_from(node_limit.clamp(1, 10_000)).unwrap_or(10_000);
    let depth = i64::try_from(focus_depth.min(5)).unwrap_or(5);
    let nodes_query = match (focus_path, folder_path) {
        (Some(_), _) => {
            "WITH RECURSIVE neighborhood(relative_path, depth) AS (
                SELECT ?, 0
                UNION
                SELECT CASE WHEN relation.relative_path = neighborhood.relative_path
                    THEN relation.target_path ELSE relation.relative_path END,
                    neighborhood.depth + 1
                FROM neighborhood
                JOIN analysis_imports AS relation
                  ON relation.analysis_id = ? AND relation.resolution = 'internal'
                 AND (relation.relative_path = neighborhood.relative_path
                      OR relation.target_path = neighborhood.relative_path)
                WHERE ? = 0 OR neighborhood.depth < ?
                LIMIT 2000
             ),
             ranked_neighborhood AS (
                SELECT relative_path, MIN(depth) AS min_depth
                FROM neighborhood
                GROUP BY relative_path
             )
             SELECT file.relative_path, file.language, file.size_bytes,
                file.in_degree, file.out_degree
             FROM ranked_neighborhood AS nb
             JOIN analysis_files AS file
               ON file.analysis_id = ? AND file.relative_path = nb.relative_path
             ORDER BY (file.relative_path = ?) DESC,
                nb.min_depth ASC,
                (file.in_degree + file.out_degree) DESC,
                file.relative_path ASC LIMIT ?"
        }
        (None, Some(_)) => {
            "SELECT relative_path, language, size_bytes, in_degree, out_degree
             FROM analysis_files
             WHERE analysis_id = ?
               AND relative_path >= (? || '/') AND relative_path < (? || '0')
             ORDER BY (in_degree + out_degree) DESC,
                relative_path ASC LIMIT ?"
        }
        (None, None) => {
            "SELECT relative_path, language, size_bytes, in_degree, out_degree
             FROM analysis_files
             WHERE analysis_id = ?
             ORDER BY (in_degree + out_degree) DESC,
                relative_path ASC LIMIT ?"
        }
    };
    let mut nodes_query = sqlx::query_as::<_, AnalysisGraphNode>(nodes_query);
    if let Some(focus_path) = focus_path {
        nodes_query = nodes_query
            .bind(focus_path)
            .bind(analysis_id)
            .bind(depth)
            .bind(depth)
            .bind(analysis_id)
            .bind(focus_path)
            .bind(limit);
    } else {
        nodes_query = nodes_query.bind(analysis_id);
        if let Some(folder_path) = folder_path {
            nodes_query = nodes_query.bind(folder_path).bind(folder_path);
        }
        nodes_query = nodes_query.bind(limit);
    }
    let nodes = nodes_query
        .fetch_all(pool)
        .await
        .map_err(|error| CommandError::database("analysis_graph_nodes", error))?;

    if focus_path.is_some()
        && !nodes
            .iter()
            .any(|node| Some(node.relative_path.as_str()) == focus_path)
    {
        return Ok(None);
    }

    let edges = if nodes.is_empty() {
        Vec::new()
    } else {
        let paths = nodes
            .iter()
            .map(|node| node.relative_path.as_str())
            .collect::<Vec<_>>();
        let mut query = QueryBuilder::<Sqlite>::new(
            "SELECT relative_path AS from_path, target_path AS to_path, source, line, re_export
             FROM analysis_imports WHERE analysis_id = ",
        );
        query
            .push_bind(analysis_id)
            .push(" AND resolution = 'internal' AND relative_path IN (");
        let mut separated = query.separated(", ");
        for path in &paths {
            separated.push_bind(*path);
        }
        separated.push_unseparated(") AND target_path IN (");
        let mut separated = query.separated(", ");
        for path in &paths {
            separated.push_bind(*path);
        }
        separated.push_unseparated(") ");
        if let Some(focus_path) = focus_path {
            query
                .push("ORDER BY CASE WHEN relative_path = ")
                .push_bind(focus_path)
                .push(" OR target_path = ")
                .push_bind(focus_path)
                .push(" THEN 0 ELSE 1 END, ");
        } else {
            query.push("ORDER BY ");
        }
        query
            .push("relative_path, line, id LIMIT ")
            .push_bind(if focus_path.is_some() {
                3_000_i64
            } else {
                1_800_i64
            });
        query
            .build_query_as::<AnalysisGraphEdge>()
            .fetch_all(pool)
            .await
            .map_err(|error| CommandError::database("analysis_graph_edges", error))?
    };

    Ok(Some(AnalysisGraphSnapshot {
        total_nodes,
        total_edges,
        nodes,
        edges,
        focus_path: focus_path.map(str::to_owned),
    }))
}

pub async fn root_candidates(
    pool: &SqlitePool,
    analysis_id: &str,
    folder_path: Option<&str>,
    limit: usize,
) -> Result<Vec<AnalysisGraphNode>, CommandError> {
    let limit = to_i64(limit.clamp(1, 100));
    let sql = if folder_path.is_some() {
        "SELECT relative_path, language, size_bytes, in_degree, out_degree
         FROM analysis_files
         WHERE analysis_id = ?
           AND relative_path >= (? || '/') AND relative_path < (? || '0')
         ORDER BY
           CASE WHEN in_degree = 0 AND out_degree > 0 THEN 0
                WHEN out_degree > in_degree THEN 1
                WHEN out_degree > 0 THEN 2
                ELSE 3
           END ASC,
           out_degree DESC,
           in_degree ASC,
           length(relative_path) ASC,
           relative_path ASC
         LIMIT ?"
    } else {
        "SELECT relative_path, language, size_bytes, in_degree, out_degree
         FROM analysis_files
         WHERE analysis_id = ?
         ORDER BY
           CASE WHEN in_degree = 0 AND out_degree > 0 THEN 0
                WHEN out_degree > in_degree THEN 1
                WHEN out_degree > 0 THEN 2
                ELSE 3
           END ASC,
           out_degree DESC,
           in_degree ASC,
           length(relative_path) ASC,
           relative_path ASC
         LIMIT ?"
    };

    let mut query = sqlx::query_as::<_, AnalysisGraphNode>(sql).bind(analysis_id);
    if let Some(folder_path) = folder_path {
        query = query.bind(folder_path).bind(folder_path);
    }
    query
        .bind(limit)
        .fetch_all(pool)
        .await
        .map_err(|error| CommandError::database("analysis_root_candidates", error))
}

pub async fn top_symbols_for_files(
    pool: &SqlitePool,
    analysis_id: &str,
    paths: &[&str],
    limit: usize,
) -> Result<Vec<AnalysisSymbolItem>, CommandError> {
    if paths.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let mut query = QueryBuilder::<Sqlite>::new(
        "SELECT name, kind, relative_path, start_line, end_line, exported
         FROM analysis_symbols
         WHERE analysis_id = ",
    );
    query.push_bind(analysis_id).push(" AND relative_path IN (");
    let mut separated = query.separated(", ");
    for path in paths {
        separated.push_bind(*path);
    }
    separated
        .push_unseparated(") ORDER BY exported DESC, relative_path ASC, start_line ASC LIMIT ");
    query.push_bind(to_i64(limit));
    query
        .build_query_as::<AnalysisSymbolItem>()
        .fetch_all(pool)
        .await
        .map_err(|error| CommandError::database("top_symbols_for_files", error))
}

pub async fn top_cycles(
    pool: &SqlitePool,
    analysis_id: &str,
    limit: usize,
) -> Result<Vec<Vec<String>>, CommandError> {
    if limit == 0 {
        return Ok(Vec::new());
    }
    let rows = sqlx::query_as::<_, CycleMemberRow>(
        "SELECT cycle.group_index, member.relative_path
         FROM analysis_cycles AS cycle
         JOIN analysis_cycle_members AS member ON member.cycle_id = cycle.id
         WHERE cycle.analysis_id = ? AND cycle.group_index < ?
         ORDER BY cycle.group_index, member.position",
    )
    .bind(analysis_id)
    .bind(to_i64(limit))
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("top_cycles", error))?;

    let mut groups = Vec::<Vec<String>>::new();
    for row in rows {
        let Ok(group_index) = usize::try_from(row.group_index) else {
            continue;
        };
        if group_index >= limit {
            continue;
        }
        while groups.len() <= group_index {
            groups.push(Vec::new());
        }
        groups[group_index].push(row.relative_path);
    }
    Ok(groups)
}

pub async fn search_files(
    pool: &SqlitePool,
    project_id: &str,
    analysis_id: &str,
    query: &str,
) -> Result<Vec<AnalysisFileItem>, CommandError> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let escaped = escape_like_pattern(query);
    let pattern = format!("%{escaped}%");
    sqlx::query_as::<_, AnalysisFileItem>(
        "SELECT file.relative_path, file.language, file.size_bytes, file.parse_eligible
         FROM analysis_files AS file
         INNER JOIN analyses AS analysis ON analysis.id = file.analysis_id
         WHERE analysis.project_id = ? AND file.analysis_id = ?
            AND file.relative_path LIKE ? ESCAPE '\\' COLLATE NOCASE
         ORDER BY file.relative_path LIMIT 20",
    )
    .bind(project_id)
    .bind(analysis_id)
    .bind(pattern)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("search_analysis_files", error))
}

fn escape_like_pattern(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for ch in value.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

pub async fn list_files(
    pool: &SqlitePool,
    project_id: &str,
    analysis_id: &str,
    offset: usize,
    limit: usize,
) -> Result<Vec<AnalysisFileItem>, CommandError> {
    let offset = i64::try_from(offset).unwrap_or(i64::MAX);
    let limit = i64::try_from(limit.clamp(1, 10_000)).unwrap_or(10_000);
    sqlx::query_as::<_, AnalysisFileItem>(
        "SELECT file.relative_path, file.language, file.size_bytes, file.parse_eligible
         FROM analysis_files AS file
         INNER JOIN analyses AS analysis ON analysis.id = file.analysis_id
         WHERE analysis.project_id = ? AND file.analysis_id = ?
         ORDER BY file.relative_path LIMIT ? OFFSET ?",
    )
    .bind(project_id)
    .bind(analysis_id)
    .bind(limit)
    .bind(offset)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("list_analysis_files", error))
}

fn to_i64(value: impl TryInto<i64>) -> i64 {
    value.try_into().unwrap_or(i64::MAX)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use sqlx::sqlite::SqlitePoolOptions;

    use super::{graph, history, load, save, search_files};
    use crate::database;

    #[tokio::test]
    async fn saves_a_complete_snapshot_and_lists_it_in_history() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory database should open");
        database::migrate(&pool)
            .await
            .expect("all migrations should run");
        sqlx::query(
            "INSERT INTO projects (id, root_path, canonical_path, display_name) VALUES (?, ?, ?, ?)",
        )
        .bind("project-1")
        .bind("/tmp/repo")
        .bind("/tmp/repo")
        .bind("repo")
        .execute(&pool)
        .await
        .expect("project row should be created");

        let repository = tempfile::tempdir().expect("repository should exist");
        std::fs::write(
            repository.path().join("a.ts"),
            "import { b } from './b'; export function a() { return b(); }",
        )
        .unwrap();
        std::fs::write(
            repository.path().join("b.ts"),
            "import './a'; export function b() {}\n",
        )
        .unwrap();
        let report = analysis_core::analyzer::analyze_repository(
            repository.path(),
            analysis_core::analyzer::AnalysisOptions::default(),
            &AtomicBool::new(false),
            |_| {},
        )
        .expect("analysis should complete");

        let saved = save(&pool, "project-1", "0.1.0", &report)
            .await
            .expect("analysis snapshot should save");
        assert_eq!(saved.status, "complete");
        assert_eq!(saved.cycle_count, 1);

        let file_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_files WHERE analysis_id = ?")
                .bind(&saved.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        let symbol_count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analysis_symbols WHERE analysis_id = ?")
                .bind(&saved.id)
                .fetch_one(&pool)
                .await
                .unwrap();
        let resolved_count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM analysis_imports WHERE analysis_id = ? AND resolution = 'internal'",
        )
        .bind(&saved.id)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(file_count, 2);
        assert_eq!(symbol_count, 2);
        assert_eq!(resolved_count, 2);

        let items = history(&pool, "project-1")
            .await
            .expect("history should load");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, saved.id);
        assert_eq!(items[0].internal_dependency_count, 2);

        let loaded = load(&pool, "project-1", &saved.id)
            .await
            .expect("analysis details should load")
            .expect("saved analysis should exist");
        assert_eq!(loaded.files.len(), 2);
        assert!(loaded
            .symbols
            .iter()
            .any(|symbol| symbol.name == "a" && symbol.exported));
        assert_eq!(loaded.edges[0].to_path, "b.ts");
        assert_eq!(
            loaded.circular_groups,
            vec![vec!["a.ts".to_owned(), "b.ts".to_owned()]]
        );

        let overview = graph(&pool, "project-1", &saved.id, None, None, 60, 2)
            .await
            .expect("dependency graph should load")
            .expect("saved analysis should exist");
        assert_eq!(overview.total_nodes, 2);
        assert_eq!(overview.total_edges, 2);
        assert_eq!(overview.nodes.len(), 2);
        assert_eq!(overview.edges.len(), 2);

        let focused = graph(&pool, "project-1", &saved.id, Some("a.ts"), None, 60, 2)
            .await
            .expect("focused dependency graph should load")
            .expect("focus file should exist");
        assert_eq!(focused.focus_path.as_deref(), Some("a.ts"));
        assert_eq!(focused.nodes.len(), 2);
        assert_eq!(focused.edges.len(), 2);

        let matches = search_files(&pool, "project-1", &saved.id, "b.ts")
            .await
            .expect("saved file search should work");
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].relative_path, "b.ts");

        sqlx::query("DELETE FROM projects WHERE id = ?")
            .bind("project-1")
            .execute(&pool)
            .await
            .expect("project should be removable");
        let remaining_analyses: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM analyses WHERE project_id = ?")
                .bind("project-1")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(remaining_analyses, 0);
    }

    #[tokio::test]
    async fn snapshot_writes_are_atomic_when_a_child_row_is_invalid() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory database should open");
        database::migrate(&pool)
            .await
            .expect("all migrations should run");
        sqlx::query(
            "INSERT INTO projects (id, root_path, canonical_path, display_name) VALUES (?, ?, ?, ?)",
        )
        .bind("project-1")
        .bind("/tmp/repo")
        .bind("/tmp/repo")
        .bind("repo")
        .execute(&pool)
        .await
        .unwrap();

        let report = analysis_core::analyzer::AnalysisReport::default();
        let error = save(&pool, "missing-project", "0.1.0", &report)
            .await
            .expect_err("invalid project foreign key should reject the snapshot");
        assert_eq!(error.code, "DATABASE_ERROR");
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM analyses")
            .fetch_one(&pool)
            .await
            .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn saves_large_cycle_groups_across_batches_and_escapes_search_wildcards() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory database should open");
        database::migrate(&pool)
            .await
            .expect("all migrations should run");
        sqlx::query(
            "INSERT INTO projects (id, root_path, canonical_path, display_name) VALUES (?, ?, ?, ?)",
        )
        .bind("project-1")
        .bind("/tmp/repo")
        .bind("/tmp/repo")
        .bind("repo")
        .execute(&pool)
        .await
        .unwrap();

        let cycle_files = (0..520)
            .map(|idx| format!("src/mod_{idx:03}.ts"))
            .collect::<Vec<_>>();
        let mut report = analysis_core::analyzer::AnalysisReport {
            files: vec![
                analysis_core::scanner::ScannedFile {
                    relative_path: "src/a_b.ts".to_owned(),
                    language: analysis_core::scanner::SourceLanguage::TypeScript,
                    size_bytes: 10,
                    modified_at_unix_ms: None,
                    parse_eligible: true,
                },
                analysis_core::scanner::ScannedFile {
                    relative_path: "src/axb.ts".to_owned(),
                    language: analysis_core::scanner::SourceLanguage::TypeScript,
                    size_bytes: 10,
                    modified_at_unix_ms: None,
                    parse_eligible: true,
                },
            ],
            ..Default::default()
        };
        report.dependencies.circular_groups = vec![analysis_core::dependency::CircularDependency {
            files: cycle_files.clone(),
        }];
        report.dependencies.stats.circular_dependency_groups = 1;

        let saved = save(&pool, "project-1", "0.1.0", &report)
            .await
            .expect("large cycle group should save across multiple batches");
        let loaded = load(&pool, "project-1", &saved.id)
            .await
            .expect("analysis should load")
            .expect("analysis should exist");
        assert_eq!(loaded.circular_groups.len(), 1);
        assert_eq!(loaded.circular_groups[0].len(), 520);
        assert_eq!(loaded.circular_groups[0][519], "src/mod_519.ts");

        let underscore_matches = search_files(&pool, "project-1", &saved.id, "a_b")
            .await
            .expect("escaped wildcard search should succeed");
        assert_eq!(underscore_matches.len(), 1);
        assert_eq!(underscore_matches[0].relative_path, "src/a_b.ts");
    }
}
