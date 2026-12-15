//! Offline dead-code and unused-export detector backed by SQLite scan snapshots.
//!
//! Identifies:
//! 1. Unreachable orphan files (`in_degree = 0` that are not entry points,
//!    framework routes, configs, or tests).
//! 2. Unused exported symbols inside active (`in_degree > 0`) modules that are
//!    never referenced by any direct or barrel-re-exported importer.

use std::collections::{HashMap, HashSet, VecDeque};

use serde::Serialize;
use sqlx::{FromRow, SqlitePool};
use tauri::State;

use crate::{errors::CommandError, path_guard::read_project_file_limited, project_store, AppState};

const MAX_ORPHAN_RESULTS: usize = 250;
const MAX_UNUSED_EXPORT_RESULTS: usize = 250;
const MAX_EXPORT_CANDIDATES: i64 = 1_500;
const MAX_CONSUMER_READ_BYTES: u64 = 512 * 1024;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrphanFileItem {
    pub relative_path: String,
    pub language: String,
    pub size_bytes: i64,
    pub out_degree: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnusedExportItem {
    pub relative_path: String,
    pub language: String,
    pub name: String,
    pub kind: String,
    pub line: i64,
    pub internal_only: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadCodeReport {
    pub total_files_scanned: i64,
    pub total_exports_checked: usize,
    pub orphan_files: Vec<OrphanFileItem>,
    pub total_orphan_count: usize,
    pub total_orphan_bytes: i64,
    pub unused_exports: Vec<UnusedExportItem>,
    pub total_unused_export_count: usize,
}

#[derive(Clone, Debug, FromRow)]
struct FileRow {
    relative_path: String,
    language: String,
    size_bytes: i64,
    parse_eligible: bool,
    in_degree: i64,
    out_degree: i64,
}

#[derive(Clone, Debug, FromRow)]
struct ImportEdgeRow {
    relative_path: String,
    target_path: String,
    re_export: bool,
}

#[derive(Clone, Debug, FromRow)]
struct ExportedSymbolRow {
    relative_path: String,
    language: String,
    name: String,
    kind: String,
    start_line: i64,
}

#[tauri::command]
pub async fn get_dead_code_report(
    state: State<'_, AppState>,
    project_id: String,
    analysis_id: String,
) -> Result<DeadCodeReport, CommandError> {
    let project = project_store::get_validated(&state.database, &project_id).await?;
    compute_dead_code_report(
        &state.database,
        &project.canonical_path,
        &project_id,
        &analysis_id,
    )
    .await
}

pub async fn compute_dead_code_report(
    pool: &SqlitePool,
    project_root: &str,
    project_id: &str,
    analysis_id: &str,
) -> Result<DeadCodeReport, CommandError> {
    let exists: i64 =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM analyses WHERE project_id = ? AND id = ?)")
            .bind(project_id)
            .bind(analysis_id)
            .fetch_one(pool)
            .await
            .map_err(|error| CommandError::database("dead_code_analysis_exists", error))?;
    if exists == 0 {
        return Err(CommandError::analysis_not_found());
    }

    let files = sqlx::query_as::<_, FileRow>(
        "SELECT relative_path, language, size_bytes, parse_eligible, in_degree, out_degree
         FROM analysis_files
         WHERE analysis_id = ?
         ORDER BY size_bytes DESC, relative_path ASC",
    )
    .bind(analysis_id)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("dead_code_files", error))?;

    let edges = sqlx::query_as::<_, ImportEdgeRow>(
        "SELECT relative_path, target_path, re_export
         FROM analysis_imports
         WHERE analysis_id = ?
           AND resolution = 'internal'
           AND target_path IS NOT NULL",
    )
    .bind(analysis_id)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("dead_code_edges", error))?;

    let exports = sqlx::query_as::<_, ExportedSymbolRow>(
        "SELECT sym.relative_path, file.language, sym.name, sym.kind, sym.start_line
         FROM analysis_symbols AS sym
         JOIN analysis_files AS file
           ON file.analysis_id = sym.analysis_id
          AND file.relative_path = sym.relative_path
         WHERE sym.analysis_id = ?
           AND sym.exported = 1
           AND file.in_degree > 0
         ORDER BY sym.relative_path ASC, sym.start_line ASC
         LIMIT ?",
    )
    .bind(analysis_id)
    .bind(MAX_EXPORT_CANDIDATES)
    .fetch_all(pool)
    .await
    .map_err(|error| CommandError::database("dead_code_exports", error))?;

    let root = project_root.to_owned();

    tauri::async_runtime::spawn_blocking(move || analyze_dead_code(&root, files, edges, exports))
        .await
        .map_err(CommandError::analysis_failed)
}

fn analyze_dead_code(
    project_root: &str,
    files: Vec<FileRow>,
    edges: Vec<ImportEdgeRow>,
    exports: Vec<ExportedSymbolRow>,
) -> DeadCodeReport {
    let total_files_scanned = i64::try_from(files.len()).unwrap_or(i64::MAX);

    // 1. Identify unreachable orphan files (`in_degree == 0` excluding entry points, routes, tests, configs).
    let mut all_orphans: Vec<OrphanFileItem> = files
        .iter()
        .filter(|file| {
            file.parse_eligible
                && file.in_degree == 0
                && !is_entry_or_test_path(&file.relative_path)
        })
        .map(|file| OrphanFileItem {
            relative_path: file.relative_path.clone(),
            language: file.language.clone(),
            size_bytes: file.size_bytes,
            out_degree: file.out_degree,
        })
        .collect();

    let total_orphan_count = all_orphans.len();
    let total_orphan_bytes = all_orphans.iter().map(|item| item.size_bytes).sum();
    all_orphans.truncate(MAX_ORPHAN_RESULTS);

    // Build reverse import adjacency so barrel re-exports forward usage to real callers
    // rather than counting a barrel's own `export { ... } from` statement as a caller.
    let mut direct_importers: HashMap<String, Vec<String>> = HashMap::new();
    let mut reexport_parents: HashMap<String, Vec<String>> = HashMap::new();
    let mut reexport_pairs: HashSet<(String, String)> = HashSet::new();
    for edge in edges {
        direct_importers
            .entry(edge.target_path.clone())
            .or_default()
            .push(edge.relative_path.clone());
        if edge.re_export {
            reexport_pairs.insert((edge.relative_path.clone(), edge.target_path.clone()));
            reexport_parents
                .entry(edge.target_path)
                .or_default()
                .push(edge.relative_path);
        }
    }

    // Filter candidate exports cleanly to avoid checking noise/reserved entry names.
    let candidates: Vec<ExportedSymbolRow> = exports
        .into_iter()
        .filter(|sym| {
            sym.name.len() >= 3
                && !is_ignored_export_name(&sym.name)
                && !is_entry_or_test_path(&sym.relative_path)
        })
        .collect();

    let total_exports_checked = candidates.len();

    // Group candidate symbols by file so consumer sets are computed once per target file.
    let mut by_file: HashMap<String, Vec<ExportedSymbolRow>> = HashMap::new();
    for sym in candidates {
        by_file
            .entry(sym.relative_path.clone())
            .or_default()
            .push(sym);
    }

    // Cache file source text across symbol checks so each importer is read from disk at most once.
    let mut source_cache: HashMap<String, Option<String>> = HashMap::new();
    let mut all_unused_exports: Vec<UnusedExportItem> = Vec::new();

    for (target_path, file_symbols) in by_file {
        let consumers = collect_transitive_consumers(
            &target_path,
            &direct_importers,
            &reexport_parents,
            &reexport_pairs,
        );
        if consumers.is_empty() {
            continue;
        }

        // Populate source cache for all consumers and the defining file before borrowing.
        let mut consumer_paths: Vec<String> = consumers.into_iter().collect();
        consumer_paths.sort_unstable();

        for path in &consumer_paths {
            source_cache
                .entry(path.clone())
                .or_insert_with(|| read_safe_source(project_root, path));
        }
        source_cache
            .entry(target_path.clone())
            .or_insert_with(|| read_safe_source(project_root, &target_path));

        let consumer_texts: Vec<&str> = consumer_paths
            .iter()
            .filter_map(|path| source_cache.get(path).and_then(|opt| opt.as_deref()))
            .collect();
        let self_text = source_cache
            .get(&target_path)
            .and_then(|opt| opt.as_deref());

        for sym in file_symbols {
            let used_externally = consumer_texts
                .iter()
                .any(|text| contains_identifier(text, &sym.name));
            if used_externally {
                continue;
            }

            let internal_only = self_text
                .map(|text| count_identifier_occurrences(text, &sym.name) > 1)
                .unwrap_or(false);

            all_unused_exports.push(UnusedExportItem {
                relative_path: sym.relative_path,
                language: sym.language,
                name: sym.name,
                kind: sym.kind,
                line: sym.start_line,
                internal_only,
            });
        }
    }

    all_unused_exports.sort_by(|a, b| {
        a.internal_only
            .cmp(&b.internal_only)
            .then_with(|| a.relative_path.cmp(&b.relative_path))
            .then_with(|| a.line.cmp(&b.line))
    });

    let total_unused_export_count = all_unused_exports.len();
    all_unused_exports.truncate(MAX_UNUSED_EXPORT_RESULTS);

    DeadCodeReport {
        total_files_scanned,
        total_exports_checked,
        orphan_files: all_orphans,
        total_orphan_count,
        total_orphan_bytes,
        unused_exports: all_unused_exports,
        total_unused_export_count,
    }
}

fn read_safe_source(project_root: &str, relative_path: &str) -> Option<String> {
    read_project_file_limited(project_root, relative_path, MAX_CONSUMER_READ_BYTES, false)
        .ok()
        .map(|(text, _)| text)
}

fn collect_transitive_consumers(
    target_path: &str,
    direct_importers: &HashMap<String, Vec<String>>,
    reexport_parents: &HashMap<String, Vec<String>>,
    reexport_pairs: &HashSet<(String, String)>,
) -> HashSet<String> {
    let mut consumers = HashSet::new();
    let mut visited_barrels = HashSet::new();
    let mut queue = VecDeque::new();
    queue.push_back(target_path.to_owned());
    visited_barrels.insert(target_path.to_owned());

    while let Some(current) = queue.pop_front() {
        if let Some(importers) = direct_importers.get(&current) {
            for importer in importers {
                if importer != target_path
                    && !reexport_pairs.contains(&(importer.clone(), current.clone()))
                {
                    consumers.insert(importer.clone());
                }
            }
        }
        if let Some(barrels) = reexport_parents.get(&current) {
            for barrel in barrels {
                if visited_barrels.insert(barrel.clone()) {
                    queue.push_back(barrel.clone());
                }
            }
        }
    }
    consumers
}

fn is_ident_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$'
}

fn contains_identifier(haystack: &str, ident: &str) -> bool {
    count_identifier_occurrences(haystack, ident) > 0
}

fn count_identifier_occurrences(haystack: &str, ident: &str) -> usize {
    if ident.is_empty() || haystack.len() < ident.len() {
        return 0;
    }
    let bytes = haystack.as_bytes();
    let mut count = 0usize;
    let mut offset = 0usize;
    while let Some(found) = haystack[offset..].find(ident) {
        let start = offset + found;
        let end = start + ident.len();
        let left_ok = start == 0 || !is_ident_byte(bytes[start - 1]);
        let right_ok = end == bytes.len() || !is_ident_byte(bytes[end]);
        if left_ok && right_ok {
            count += 1;
        }
        offset = start + ident.len();
    }
    count
}

fn is_ignored_export_name(name: &str) -> bool {
    matches!(
        name,
        "default"
            | "constructor"
            | "main"
            | "init"
            | "render"
            | "setup"
            | "handler"
            | "middleware"
            | "metadata"
            | "generateMetadata"
            | "GET"
            | "POST"
            | "PUT"
            | "PATCH"
            | "DELETE"
    )
}

fn is_entry_or_test_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".d.ts") || lower.ends_with(".d.mts") || lower.ends_with(".d.cts") {
        return true;
    }

    // Skip tests, scripts, migrations, and fixtures.
    for segment in lower.split('/') {
        if matches!(
            segment,
            "__tests__"
                | "__mocks__"
                | "test"
                | "tests"
                | "spec"
                | "specs"
                | "e2e"
                | "fixtures"
                | "mocks"
                | "scripts"
                | "migrations"
                | "supabase"
        ) {
            return true;
        }
    }

    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    if file_name.contains(".test.")
        || file_name.contains(".spec.")
        || file_name.ends_with("_test.go")
        || file_name.ends_with("_test.rs")
        || file_name.ends_with("_test.py")
        || file_name.starts_with("test_")
    {
        return true;
    }

    // File-based router directories (Next.js / Expo Router / SvelteKit / Nuxt).
    if lower.starts_with("app/")
        || lower.starts_with("src/app/")
        || lower.starts_with("pages/")
        || lower.starts_with("src/pages/")
        || lower.starts_with("routes/")
        || lower.starts_with("src/routes/")
    {
        return true;
    }

    let stem = file_name.split('.').next().unwrap_or(file_name);
    if matches!(
        stem,
        "main"
            | "index"
            | "app"
            | "_app"
            | "_document"
            | "_layout"
            | "layout"
            | "page"
            | "route"
            | "loading"
            | "error"
            | "not-found"
            | "middleware"
            | "server"
            | "lib"
            | "mod"
            | "program"
            | "startup"
            | "cli"
            | "entrypoint"
            | "bootstrap"
            | "build"
            | "manage"
            | "wsgi"
            | "asgi"
            | "conftest"
            | "setup"
    ) {
        return true;
    }

    if file_name.contains(".config.")
        || matches!(
            stem,
            "vite"
                | "vitest"
                | "jest"
                | "eslint"
                | "prettier"
                | "tailwind"
                | "next"
                | "metro"
                | "babel"
        )
    {
        return true;
    }

    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::tempdir;

    fn file(path: &str, size_bytes: i64, in_degree: i64, out_degree: i64) -> FileRow {
        FileRow {
            relative_path: path.to_owned(),
            language: "typescript".to_owned(),
            size_bytes,
            parse_eligible: true,
            in_degree,
            out_degree,
        }
    }

    #[test]
    fn skips_entries_routes_and_tests_while_catching_true_orphans() {
        let files = vec![
            file("src/main.tsx", 500, 0, 2),
            file("src/app/(app)/_layout.tsx", 800, 0, 3),
            file("src/components/Button.test.tsx", 600, 0, 1),
            file("src/legacy/OldPromoModal.tsx", 2400, 0, 1),
            file("src/utils/deadHelper.ts", 900, 0, 0),
            file("src/components/Button.tsx", 1200, 4, 0),
        ];

        let report = analyze_dead_code(".", files, Vec::new(), Vec::new());
        let orphan_paths: Vec<&str> = report
            .orphan_files
            .iter()
            .map(|item| item.relative_path.as_str())
            .collect();

        assert_eq!(
            orphan_paths,
            vec!["src/legacy/OldPromoModal.tsx", "src/utils/deadHelper.ts"]
        );
        assert_eq!(report.total_orphan_bytes, 3300);
    }

    #[test]
    fn detects_unused_exports_and_internal_only_exports_through_barrels() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        fs::create_dir_all(root.join("src")).unwrap();

        fs::write(
            root.join("src/helpers.ts"),
            "export function usedFn() { return 1; }\nexport function unusedFn() { return 2; }\nexport function localOnlyFn() { return 3; }\nexport function caller() { return localOnlyFn(); }\n",
        )
        .unwrap();
        fs::write(
            root.join("src/barrel.ts"),
            "export { usedFn, unusedFn } from './helpers';\n",
        )
        .unwrap();
        fs::write(
            root.join("src/consumer.ts"),
            "import { usedFn } from './barrel';\nexport function run() { return usedFn(); }\n",
        )
        .unwrap();

        let files = vec![
            file("src/helpers.ts", 200, 1, 0),
            file("src/barrel.ts", 60, 1, 1),
            file("src/consumer.ts", 90, 0, 1),
        ];
        let edges = vec![
            ImportEdgeRow {
                relative_path: "src/barrel.ts".to_owned(),
                target_path: "src/helpers.ts".to_owned(),
                re_export: true,
            },
            ImportEdgeRow {
                relative_path: "src/consumer.ts".to_owned(),
                target_path: "src/barrel.ts".to_owned(),
                re_export: false,
            },
        ];
        let exports = vec![
            ExportedSymbolRow {
                relative_path: "src/helpers.ts".to_owned(),
                language: "typescript".to_owned(),
                name: "usedFn".to_owned(),
                kind: "function".to_owned(),
                start_line: 1,
            },
            ExportedSymbolRow {
                relative_path: "src/helpers.ts".to_owned(),
                language: "typescript".to_owned(),
                name: "unusedFn".to_owned(),
                kind: "function".to_owned(),
                start_line: 2,
            },
            ExportedSymbolRow {
                relative_path: "src/helpers.ts".to_owned(),
                language: "typescript".to_owned(),
                name: "localOnlyFn".to_owned(),
                kind: "function".to_owned(),
                start_line: 3,
            },
        ];

        let report = analyze_dead_code(root.to_str().unwrap(), files, edges, exports);
        assert_eq!(report.unused_exports.len(), 2);
        assert_eq!(report.unused_exports[0].name, "unusedFn");
        assert!(!report.unused_exports[0].internal_only);
        assert_eq!(report.unused_exports[1].name, "localOnlyFn");
        assert!(report.unused_exports[1].internal_only);
    }
}
