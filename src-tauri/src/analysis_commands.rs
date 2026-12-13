use std::{
    io::Read,
    path::{Component, Path, PathBuf},
    sync::Arc,
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::{analysis_store, errors::CommandError, project_store, AppState};

const SAMPLE_FILE_LIMIT: usize = 40;
const SAMPLE_SYMBOL_LIMIT: usize = 100;
const SAMPLE_IMPORT_LIMIT: usize = 50;
const SAMPLE_EDGE_LIMIT: usize = 100;
const SAMPLE_CYCLE_LIMIT: usize = 20;
const INSPECTOR_SOURCE_LIMIT: u64 = 512 * 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisSource {
    pub relative_path: String,
    pub content: String,
    pub line_count: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisProgressPayload {
    pub project_id: String,
    pub phase: &'static str,
    pub processed_files: usize,
    pub total_files: usize,
    pub symbols_found: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedFileSummary {
    pub relative_path: String,
    pub language: &'static str,
    pub size_bytes: u64,
    pub parse_eligible: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisSummary {
    pub analysis_id: String,
    pub project_id: String,
    pub analyzed_at: String,
    pub status: String,
    pub source_files: usize,
    pub files_analyzed: usize,
    pub files_unavailable: usize,
    pub files_timed_out: usize,
    pub files_with_syntax_errors: usize,
    pub files_skipped_by_limit: usize,
    pub oversized_files: usize,
    pub sensitive_files_skipped: usize,
    pub symlinks_skipped: usize,
    pub inaccessible_entries: usize,
    pub visited_directories: usize,
    pub total_source_bytes: u64,
    pub symbols_found: usize,
    pub imports_found: usize,
    pub internal_dependencies: usize,
    pub external_imports: usize,
    pub unresolved_local_imports: usize,
    pub circular_dependency_groups: usize,
    pub truncated: bool,
    pub cancelled: bool,
    pub sample_files: Vec<ScannedFileSummary>,
    pub sample_symbols: Vec<SymbolSummary>,
    pub sample_imports: Vec<ImportSummary>,
    pub sample_edges: Vec<DependencyEdgeSummary>,
    pub circular_groups: Vec<CircularDependencySummary>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolSummary {
    pub name: String,
    pub kind: &'static str,
    pub relative_path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub exported: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub source: String,
    pub relative_path: String,
    pub line: usize,
    pub re_export: bool,
    pub resolution: String,
    pub target_path: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DependencyEdgeSummary {
    pub from_path: String,
    pub to_path: String,
    pub source: String,
    pub line: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CircularDependencySummary {
    pub files: Vec<String>,
}

#[tauri::command]
pub async fn analyze_project(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: String,
) -> Result<AnalysisSummary, CommandError> {
    let project = project_store::open(&state.database, project_id.clone()).await?;
    let cancellation = state.analysis_control.start(project_id.clone())?;
    let analysis_control = Arc::clone(&state.analysis_control);
    let project_id_for_work = project_id.clone();
    let project_root = PathBuf::from(project.canonical_path);

    let task = tauri::async_runtime::spawn_blocking(move || {
        analysis_core::analyzer::analyze_repository(
            &project_root,
            analysis_core::analyzer::AnalysisOptions::default(),
            &cancellation,
            |progress| {
                let _ = app.emit(
                    "analysis-progress",
                    AnalysisProgressPayload {
                        project_id: project_id_for_work.clone(),
                        phase: progress.phase,
                        processed_files: progress.processed_files,
                        total_files: progress.total_files,
                        symbols_found: progress.symbols_found,
                    },
                );
            },
        )
    });

    let task_result = task.await;
    analysis_control.finish(&project_id);
    let report = task_result
        .map_err(CommandError::analysis_failed)?
        .map_err(CommandError::analysis_failed)?;

    let saved = analysis_store::save(
        &state.database,
        &project_id,
        analysis_core::engine_version(),
        &report,
    )
    .await?;
    let snapshot = analysis_store::load(&state.database, &project_id, &saved.id)
        .await?
        .ok_or_else(CommandError::analysis_not_found)?;

    Ok(summary_from_snapshot(snapshot))
}

#[tauri::command]
pub async fn cancel_analysis(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<(), CommandError> {
    state.analysis_control.cancel(&project_id)
}

#[tauri::command]
pub async fn list_analysis_history(
    state: State<'_, AppState>,
    project_id: String,
) -> Result<Vec<analysis_store::AnalysisHistoryItem>, CommandError> {
    analysis_store::history(&state.database, &project_id).await
}

#[tauri::command]
pub async fn get_analysis(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
) -> Result<AnalysisSummary, CommandError> {
    let snapshot = analysis_store::load(&state.database, &project_id, &analysis_id)
        .await?
        .ok_or_else(CommandError::analysis_not_found)?;
    Ok(summary_from_snapshot(snapshot))
}

#[tauri::command]
pub async fn get_analysis_graph(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    focus_path: Option<String>,
    folder_path: Option<String>,
    node_limit: Option<usize>,
    focus_depth: Option<usize>,
) -> Result<analysis_store::AnalysisGraphSnapshot, CommandError> {
    if let Some(folder_path) = folder_path.as_deref() {
        safe_source_path(folder_path)?;
    }
    analysis_store::graph(
        &state.database,
        &project_id,
        &analysis_id,
        focus_path.as_deref(),
        folder_path.as_deref(),
        node_limit.unwrap_or(10_000),
        focus_depth.unwrap_or(1),
    )
    .await?
    .ok_or_else(CommandError::analysis_not_found)
}

#[tauri::command]
pub async fn search_analysis_files(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    query: String,
) -> Result<Vec<analysis_store::AnalysisFileItem>, CommandError> {
    if query.chars().count() > 160 {
        return Err(CommandError::invalid_search_query());
    }
    analysis_store::search_files(&state.database, &project_id, &analysis_id, &query).await
}

#[tauri::command]
pub async fn list_analysis_files(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    offset: usize,
    limit: usize,
) -> Result<Vec<analysis_store::AnalysisFileItem>, CommandError> {
    analysis_store::list_files(&state.database, &project_id, &analysis_id, offset, limit).await
}

#[tauri::command]
pub async fn get_analysis_source(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
    relative_path: String,
) -> Result<AnalysisSource, CommandError> {
    let path = safe_source_path(&relative_path)?;

    let scanned = sqlx::query_scalar::<_, i64>(
        "SELECT EXISTS(
            SELECT 1 FROM analysis_files AS file
            JOIN analyses AS analysis ON analysis.id = file.analysis_id
            WHERE analysis.project_id = ? AND file.analysis_id = ? AND file.relative_path = ?
        )",
    )
    .bind(&project_id)
    .bind(&analysis_id)
    .bind(&relative_path)
    .fetch_one(&state.database)
    .await
    .map_err(|error| CommandError::database("get_analysis_source", error))?;
    if scanned == 0 {
        return Err(CommandError::source_not_available());
    }

    let project = project_store::get_validated(&state.database, &project_id).await?;
    let root = PathBuf::from(project.canonical_path);
    let requested = root.join(path);
    let canonical = requested
        .canonicalize()
        .map_err(|_| CommandError::source_not_available())?;
    if !canonical.starts_with(&root) || !canonical.is_file() {
        return Err(CommandError::source_not_available());
    }

    let content = tauri::async_runtime::spawn_blocking(move || {
        let file =
            std::fs::File::open(canonical).map_err(|_| CommandError::source_not_available())?;
        if file
            .metadata()
            .map_err(|_| CommandError::source_not_available())?
            .len()
            > INSPECTOR_SOURCE_LIMIT
        {
            return Err(CommandError::source_too_large());
        }

        let mut content = String::new();
        file.take(INSPECTOR_SOURCE_LIMIT + 1)
            .read_to_string(&mut content)
            .map_err(|_| CommandError::source_read_failed())?;
        if content.len() as u64 > INSPECTOR_SOURCE_LIMIT {
            return Err(CommandError::source_too_large());
        }
        Ok(content)
    })
    .await
    .map_err(|_| CommandError::source_read_failed())??;
    let line_count = content
        .lines()
        .count()
        .max(usize::from(!content.is_empty()));

    Ok(AnalysisSource {
        relative_path,
        content,
        line_count,
    })
}

fn safe_source_path(relative_path: &str) -> Result<&Path, CommandError> {
    let path = Path::new(relative_path);
    if relative_path.is_empty()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(CommandError::source_not_available());
    }
    Ok(path)
}

#[cfg(test)]
mod source_path_tests {
    use super::safe_source_path;

    #[test]
    fn source_path_accepts_only_nonempty_relative_paths_without_parent_components() {
        assert!(safe_source_path("src/lib.ts").is_ok());
        assert!(safe_source_path("").is_err());
        assert!(safe_source_path("../outside.ts").is_err());
        assert!(safe_source_path("src/../../outside.ts").is_err());
        assert!(safe_source_path("/etc/passwd").is_err());
    }
}

fn summary_from_snapshot(snapshot: analysis_store::AnalysisSnapshot) -> AnalysisSummary {
    let record = snapshot.record;
    let truncated = record.status == "limited";
    let cancelled = record.status == "cancelled";
    let sample_files = snapshot
        .files
        .into_iter()
        .take(SAMPLE_FILE_LIMIT)
        .map(|file| ScannedFileSummary {
            relative_path: file.relative_path,
            language: if file.language == "typescript" {
                "typescript"
            } else {
                "javascript"
            },
            size_bytes: u64::try_from(file.size_bytes).unwrap_or_default(),
            parse_eligible: file.parse_eligible,
        })
        .collect();
    let sample_symbols = snapshot
        .symbols
        .into_iter()
        .take(SAMPLE_SYMBOL_LIMIT)
        .map(|symbol| SymbolSummary {
            name: symbol.name,
            kind: match symbol.kind.as_str() {
                "class" => "class",
                "method" => "method",
                _ => "function",
            },
            relative_path: symbol.relative_path,
            start_line: usize::try_from(symbol.start_line).unwrap_or_default(),
            end_line: usize::try_from(symbol.end_line).unwrap_or_default(),
            exported: symbol.exported,
        })
        .collect();
    let sample_imports = snapshot
        .imports
        .into_iter()
        .take(SAMPLE_IMPORT_LIMIT)
        .map(|import| ImportSummary {
            source: import.source,
            relative_path: import.relative_path,
            line: usize::try_from(import.line).unwrap_or_default(),
            re_export: import.re_export,
            resolution: import.resolution,
            target_path: import.target_path,
        })
        .collect();
    let sample_edges = snapshot
        .edges
        .into_iter()
        .take(SAMPLE_EDGE_LIMIT)
        .map(|edge| DependencyEdgeSummary {
            from_path: edge.from_path,
            to_path: edge.to_path,
            source: edge.source,
            line: usize::try_from(edge.line).unwrap_or_default(),
        })
        .collect();
    let circular_groups = snapshot
        .circular_groups
        .into_iter()
        .take(SAMPLE_CYCLE_LIMIT)
        .map(|files| CircularDependencySummary { files })
        .collect();

    AnalysisSummary {
        analysis_id: record.id,
        project_id: record.project_id,
        analyzed_at: record.created_at,
        status: record.status.clone(),
        source_files: usize::try_from(record.source_file_count).unwrap_or_default(),
        files_analyzed: usize::try_from(record.parsed_file_count).unwrap_or_default(),
        files_unavailable: usize::try_from(record.files_unavailable).unwrap_or_default(),
        files_timed_out: usize::try_from(record.files_timed_out).unwrap_or_default(),
        files_with_syntax_errors: usize::try_from(record.files_with_errors).unwrap_or_default(),
        files_skipped_by_limit: usize::try_from(record.files_skipped_by_limit).unwrap_or_default(),
        oversized_files: usize::try_from(record.oversized_file_count).unwrap_or_default(),
        sensitive_files_skipped: usize::try_from(record.sensitive_file_count).unwrap_or_default(),
        symlinks_skipped: usize::try_from(record.symlink_count).unwrap_or_default(),
        inaccessible_entries: usize::try_from(record.inaccessible_entry_count).unwrap_or_default(),
        visited_directories: usize::try_from(record.visited_directory_count).unwrap_or_default(),
        total_source_bytes: u64::try_from(record.total_source_bytes).unwrap_or_default(),
        symbols_found: usize::try_from(record.symbol_count).unwrap_or_default(),
        imports_found: usize::try_from(record.import_count).unwrap_or_default(),
        internal_dependencies: usize::try_from(record.internal_dependency_count)
            .unwrap_or_default(),
        external_imports: usize::try_from(record.external_import_count).unwrap_or_default(),
        unresolved_local_imports: usize::try_from(record.unresolved_import_count)
            .unwrap_or_default(),
        circular_dependency_groups: usize::try_from(record.cycle_count).unwrap_or_default(),
        truncated,
        cancelled,
        sample_files,
        sample_symbols,
        sample_imports,
        sample_edges,
        circular_groups,
    }
}
