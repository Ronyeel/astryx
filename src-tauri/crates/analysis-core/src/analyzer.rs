//! Local syntax analysis for the languages currently discovered by the scanner.

use std::{
    error::Error,
    fmt, fs,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

use tree_sitter::{Language, Node, Parser};

use crate::scanner::{scan_repository, ScanOptions, ScanStats, ScannedFile};

const MAX_ANALYZED_FILES: usize = 10_000;
const MAX_ANALYSIS_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ANALYSIS_DURATION: Duration = Duration::from_secs(180);
const MAX_SYMBOL_RECORDS: usize = 100_000;
const MAX_IMPORT_REFERENCES: usize = 50_000;
const MAX_AST_NODES_PER_FILE: usize = 250_000;
const PARSE_TIMEOUT_MICROS: u64 = 300_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SymbolKind {
    Function,
    Class,
    Method,
}

impl SymbolKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Function => "function",
            Self::Class => "class",
            Self::Method => "method",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Symbol {
    pub name: String,
    pub kind: SymbolKind,
    pub relative_path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub exported: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ImportReference {
    pub source: String,
    pub relative_path: String,
    pub line: usize,
    pub re_export: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct AnalysisProgress {
    pub phase: &'static str,
    pub processed_files: usize,
    pub total_files: usize,
    pub symbols_found: usize,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AnalysisStats {
    pub files_discovered: usize,
    pub files_analyzed: usize,
    pub files_unavailable: usize,
    pub files_timed_out: usize,
    pub files_with_syntax_errors: usize,
    pub files_skipped_by_limit: usize,
    pub symbols_found: usize,
    pub imports_found: usize,
    pub truncated: bool,
    pub cancelled: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct AnalysisReport {
    pub scan_stats: ScanStats,
    pub stats: AnalysisStats,
    pub dependencies: crate::dependency::DependencyReport,
    pub files: Vec<ScannedFile>,
    pub symbols: Vec<Symbol>,
    pub imports: Vec<ImportReference>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct AnalysisOptions {
    pub scan: ScanOptions,
    pub max_analyzed_files: usize,
    pub max_total_source_bytes: u64,
    pub max_duration: Duration,
    pub max_ast_nodes_per_file: usize,
    pub parse_timeout_micros: u64,
}

impl Default for AnalysisOptions {
    fn default() -> Self {
        Self {
            scan: ScanOptions::default(),
            max_analyzed_files: MAX_ANALYZED_FILES,
            max_total_source_bytes: MAX_ANALYSIS_BYTES,
            max_duration: MAX_ANALYSIS_DURATION,
            max_ast_nodes_per_file: MAX_AST_NODES_PER_FILE,
            parse_timeout_micros: PARSE_TIMEOUT_MICROS,
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum AnalysisError {
    InvalidOptions,
    Scan(crate::scanner::ScanError),
}

impl fmt::Display for AnalysisError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidOptions => {
                formatter.write_str("analysis limits must be greater than zero")
            }
            Self::Scan(error) => write!(formatter, "{error}"),
        }
    }
}

impl Error for AnalysisError {}

pub fn analyze_repository<F>(
    root: &Path,
    options: AnalysisOptions,
    cancellation: &AtomicBool,
    mut on_progress: F,
) -> Result<AnalysisReport, AnalysisError>
where
    F: FnMut(AnalysisProgress),
{
    if options.max_analyzed_files == 0
        || options.max_total_source_bytes == 0
        || options.max_duration.is_zero()
        || options.max_ast_nodes_per_file == 0
        || options.parse_timeout_micros == 0
    {
        return Err(AnalysisError::InvalidOptions);
    }

    let scan = scan_repository(root, options.scan, cancellation, |progress| {
        on_progress(AnalysisProgress {
            phase: "discovering",
            processed_files: progress.source_files,
            total_files: 0,
            symbols_found: 0,
        });
    })
    .map_err(AnalysisError::Scan)?;
    let canonical_root = root
        .canonicalize()
        .map_err(|_| AnalysisError::Scan(crate::scanner::ScanError::InvalidRoot))?;

    let mut report = AnalysisReport {
        scan_stats: scan.stats.clone(),
        stats: AnalysisStats {
            files_discovered: scan.stats.parse_eligible_files,
            truncated: scan.stats.truncated,
            cancelled: scan.stats.cancelled,
            ..AnalysisStats::default()
        },
        ..AnalysisReport::default()
    };
    let eligible_files = scan
        .files
        .iter()
        .filter(|file| file.parse_eligible)
        .collect::<Vec<_>>();
    let mut selected_files = Vec::new();
    let mut selected_bytes = 0u64;
    for file in &eligible_files {
        if selected_files.len() >= options.max_analyzed_files {
            break;
        }
        let Some(total_bytes) = selected_bytes.checked_add(file.size_bytes) else {
            break;
        };
        if total_bytes > options.max_total_source_bytes {
            continue;
        }
        selected_bytes = total_bytes;
        selected_files.push(*file);
    }
    let files_to_analyze = selected_files.len();
    report.stats.files_skipped_by_limit = eligible_files.len().saturating_sub(files_to_analyze);
    report.stats.truncated |= report.stats.files_skipped_by_limit > 0;
    let started_at = Instant::now();

    on_progress(AnalysisProgress {
        phase: "parsing",
        processed_files: 0,
        total_files: files_to_analyze,
        symbols_found: 0,
    });

    for (index, file) in selected_files.into_iter().enumerate() {
        if started_at.elapsed() >= options.max_duration {
            report.stats.files_skipped_by_limit = report
                .stats
                .files_skipped_by_limit
                .saturating_add(files_to_analyze.saturating_sub(index));
            report.stats.truncated = true;
            break;
        }
        if cancellation.load(Ordering::Relaxed) {
            report.stats.cancelled = true;
            break;
        }

        match analyze_file(&canonical_root, file, options) {
            Ok(Some(file_result)) => {
                report.stats.files_analyzed += 1;
                if file_result.has_syntax_errors {
                    report.stats.files_with_syntax_errors += 1;
                }
                if file_result.truncated {
                    report.stats.truncated = true;
                }
                report.stats.symbols_found = report
                    .stats
                    .symbols_found
                    .saturating_add(file_result.symbols.len());
                report.stats.imports_found = report
                    .stats
                    .imports_found
                    .saturating_add(file_result.imports.len());
                let symbols_truncated =
                    append_bounded(&mut report.symbols, file_result.symbols, MAX_SYMBOL_RECORDS);
                let imports_truncated = append_bounded(
                    &mut report.imports,
                    file_result.imports,
                    MAX_IMPORT_REFERENCES,
                );
                report.stats.truncated |= symbols_truncated || imports_truncated;
            }
            Ok(None) => report.stats.files_timed_out += 1,
            Err(()) => report.stats.files_unavailable += 1,
        }

        let completed = index + 1;
        if completed % 32 == 0 || completed == files_to_analyze {
            on_progress(AnalysisProgress {
                phase: "parsing",
                processed_files: completed,
                total_files: files_to_analyze,
                symbols_found: report.stats.symbols_found,
            });
        }
    }

    report.stats.cancelled |= cancellation.load(Ordering::Relaxed);
    if files_to_analyze == 0 {
        on_progress(AnalysisProgress {
            phase: "parsing",
            processed_files: 0,
            total_files: 0,
            symbols_found: 0,
        });
    }
    report.files = scan.files;
    report.dependencies = crate::dependency::analyze_dependencies(
        &report.files,
        &report.imports,
        report.stats.imports_found > report.imports.len(),
    );
    report.stats.truncated |= report.dependencies.stats.truncated;
    Ok(report)
}

struct FileAnalysis {
    symbols: Vec<Symbol>,
    imports: Vec<ImportReference>,
    has_syntax_errors: bool,
    truncated: bool,
}

fn analyze_file(
    root: &Path,
    file: &ScannedFile,
    options: AnalysisOptions,
) -> Result<Option<FileAnalysis>, ()> {
    let source_path = root.join(PathBuf::from(&file.relative_path));
    let canonical_path = source_path.canonicalize().map_err(|_| ())?;
    if !canonical_path.starts_with(root) {
        return Err(());
    }
    let metadata = fs::symlink_metadata(&source_path).map_err(|_| ())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(());
    }
    if metadata.len() > options.scan.max_file_size_bytes {
        return Err(());
    }

    let source = fs::read(&source_path).map_err(|_| ())?;
    // Recheck after reading so a path swapped during the read is never parsed or returned.
    let path_after_read = source_path.canonicalize().map_err(|_| ())?;
    if !path_after_read.starts_with(root)
        || fs::symlink_metadata(&source_path)
            .map_err(|_| ())?
            .file_type()
            .is_symlink()
    {
        return Err(());
    }

    let language = language_for_file(&file.relative_path);
    let Some(language) = language else {
        return Err(());
    };
    let mut parser = Parser::new();
    parser.set_language(&language).map_err(|_| ())?;
    #[allow(deprecated)]
    parser.set_timeout_micros(options.parse_timeout_micros);
    let Some(tree) = parser.parse(&source, None) else {
        return Ok(None);
    };

    let mut result = FileAnalysis {
        symbols: Vec::new(),
        imports: Vec::new(),
        has_syntax_errors: tree.root_node().has_error(),
        truncated: false,
    };
    collect_nodes(
        tree.root_node(),
        &source,
        file,
        options.max_ast_nodes_per_file,
        &mut result,
    );
    Ok(Some(result))
}

fn language_for_file(path: &str) -> Option<Language> {
    match Path::new(path)
        .extension()?
        .to_str()?
        .to_ascii_lowercase()
        .as_str()
    {
        "tsx" => Some(tree_sitter_typescript::LANGUAGE_TSX.into()),
        "ts" | "mts" | "cts" => Some(tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()),
        "js" | "jsx" | "mjs" | "cjs" => Some(tree_sitter_javascript::LANGUAGE.into()),
        _ => None,
    }
}

fn collect_nodes(
    root: Node<'_>,
    source: &[u8],
    file: &ScannedFile,
    node_limit: usize,
    result: &mut FileAnalysis,
) {
    let mut pending = vec![root];
    let mut visited = 0usize;
    while let Some(node) = pending.pop() {
        visited += 1;
        if visited > node_limit {
            result.truncated = true;
            break;
        }
        let kind = node.kind();
        if let Some(symbol) = symbol_for_node(node, source, file) {
            result.symbols.push(symbol);
        }
        if kind == "import_statement"
            || (kind == "export_statement" && node.child_by_field_name("source").is_some())
        {
            if let Some(source_node) = node.child_by_field_name("source") {
                if let Some(import_source) = source_text(source_node, source) {
                    result.imports.push(ImportReference {
                        source: import_source,
                        relative_path: file.relative_path.clone(),
                        line: node.start_position().row + 1,
                        re_export: kind == "export_statement",
                    });
                }
            }
        }
        for child_index in (0..node.child_count()).rev() {
            if let Some(child) = node.child(child_index) {
                pending.push(child);
            }
        }
    }
}

fn symbol_for_node(node: Node<'_>, source: &[u8], file: &ScannedFile) -> Option<Symbol> {
    let (name_node, kind) = match node.kind() {
        "function_declaration" | "generator_function_declaration" => {
            (node.child_by_field_name("name")?, SymbolKind::Function)
        }
        "class_declaration" | "abstract_class_declaration" => {
            (node.child_by_field_name("name")?, SymbolKind::Class)
        }
        "method_definition" => (node.child_by_field_name("name")?, SymbolKind::Method),
        "variable_declarator" => {
            let value = node.child_by_field_name("value")?;
            if !matches!(
                value.kind(),
                "arrow_function" | "function_expression" | "generator_function"
            ) {
                return None;
            }
            (node.child_by_field_name("name")?, SymbolKind::Function)
        }
        _ => return None,
    };

    let name = source_text(name_node, source)?;
    Some(Symbol {
        name,
        kind,
        relative_path: file.relative_path.clone(),
        start_line: node.start_position().row + 1,
        end_line: node.end_position().row + 1,
        exported: is_exported(node),
    })
}

fn source_text(node: Node<'_>, source: &[u8]) -> Option<String> {
    let text = source.get(node.byte_range())?;
    let text = std::str::from_utf8(text).ok()?;
    if text.starts_with('\'') || text.starts_with('"') || text.starts_with('`') {
        Some(text.get(1..text.len().saturating_sub(1))?.to_owned())
    } else {
        Some(text.to_owned())
    }
}

fn is_exported(node: Node<'_>) -> bool {
    let mut child = node;
    while let Some(parent) = child.parent() {
        match parent.kind() {
            "export_statement" => return true,
            "program"
            | "function_declaration"
            | "generator_function_declaration"
            | "class_declaration"
            | "class_body"
            | "method_definition"
            | "arrow_function"
            | "function_expression"
            | "statement_block" => return false,
            _ => child = parent,
        }
    }
    false
}

fn append_bounded<T>(target: &mut Vec<T>, values: Vec<T>, limit: usize) -> bool {
    let remaining = limit.saturating_sub(target.len());
    let truncated = values.len() > remaining;
    target.extend(values.into_iter().take(remaining));
    truncated
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::atomic::AtomicBool};

    use super::{analyze_repository, AnalysisOptions, SymbolKind};

    #[test]
    fn extracts_typescript_and_javascript_symbols_and_imports() {
        let repository = tempfile::tempdir().expect("temporary repository should be created");
        fs::create_dir_all(repository.path().join("src")).unwrap();
        fs::write(
            repository.path().join("src/app.ts"),
            "import { run } from './runner';\nexport function start() {}\nclass Worker { execute() {} }\nconst helper = () => {};\n",
        )
        .unwrap();
        fs::write(
            repository.path().join("src/runner.js"),
            "export const run = function () {};\nexport default class Runner { go() {} }\n",
        )
        .unwrap();
        fs::write(
            repository.path().join("src/panel.tsx"),
            "export const Panel = () => <section />;\n",
        )
        .unwrap();

        let report = analyze_repository(
            repository.path(),
            AnalysisOptions::default(),
            &AtomicBool::new(false),
            |_| {},
        )
        .expect("repository should analyze");

        assert_eq!(report.stats.files_analyzed, 3);
        assert_eq!(report.stats.imports_found, 1);
        assert!(report.symbols.iter().any(|symbol| {
            symbol.name == "start" && symbol.kind == SymbolKind::Function && symbol.exported
        }));
        assert!(report
            .symbols
            .iter()
            .any(|symbol| { symbol.name == "execute" && symbol.kind == SymbolKind::Method }));
        assert!(report
            .symbols
            .iter()
            .any(|symbol| { symbol.name == "helper" && symbol.kind == SymbolKind::Function }));
        assert!(report.symbols.iter().any(|symbol| {
            symbol.name == "Panel" && symbol.kind == SymbolKind::Function && symbol.exported
        }));
        assert!(report
            .imports
            .iter()
            .any(|reference| reference.source == "./runner"));
    }

    #[test]
    fn reports_syntax_errors_and_rejects_zero_limits() {
        let repository = tempfile::tempdir().expect("temporary repository should be created");
        fs::write(repository.path().join("broken.js"), "function broken( {").unwrap();

        let report = analyze_repository(
            repository.path(),
            AnalysisOptions::default(),
            &AtomicBool::new(false),
            |_| {},
        )
        .expect("syntax errors should be reported, not treated as a crash");
        assert_eq!(report.stats.files_with_syntax_errors, 1);

        let error = analyze_repository(
            repository.path(),
            AnalysisOptions {
                max_analyzed_files: 0,
                ..AnalysisOptions::default()
            },
            &AtomicBool::new(false),
            |_| {},
        )
        .expect_err("zero file limits should be rejected");
        assert_eq!(error, super::AnalysisError::InvalidOptions);
    }

    #[test]
    fn enforces_the_total_source_byte_limit() {
        let repository = tempfile::tempdir().expect("temporary repository should be created");
        fs::write(repository.path().join("a.ts"), "export function a() {}").unwrap();
        fs::write(repository.path().join("b.ts"), "export function b() {}").unwrap();

        let report = analyze_repository(
            repository.path(),
            AnalysisOptions {
                max_total_source_bytes: 1,
                ..AnalysisOptions::default()
            },
            &AtomicBool::new(false),
            |_| {},
        )
        .expect("the byte cap should produce a partial report");

        assert_eq!(report.stats.files_analyzed, 0);
        assert_eq!(report.stats.files_skipped_by_limit, 2);
        assert!(report.stats.truncated);
    }
}
