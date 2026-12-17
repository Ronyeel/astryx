//! Local syntax analysis for the languages currently discovered by the scanner.

use std::{
    error::Error,
    fmt,
    fs::{self, File},
    io::Read,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

use tree_sitter::{Language, Node, Parser};

use crate::scanner::{scan_repository_with_root, ScanOptions, ScanStats, ScannedFile};

const MAX_ANALYZED_FILES: usize = 10_000;
const MAX_ANALYSIS_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ANALYSIS_DURATION: Duration = Duration::from_secs(180);
const MAX_SYMBOL_RECORDS: usize = 100_000;
const MAX_IMPORT_REFERENCES: usize = 50_000;
const MAX_AST_NODES_PER_FILE: usize = 250_000;
const PARSE_TIMEOUT_MICROS: u64 = 300_000;
const MAX_WORKER_THREADS: usize = 4;
const RETAINED_READ_BUFFER_CAP: usize = 256 * 1024;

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
    pub calls: Vec<crate::call_graph::CallEdge>,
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

    let (scan, canonical_root) =
        scan_repository_with_root(root, options.scan, cancellation, |progress| {
            on_progress(AnalysisProgress {
                phase: "discovering",
                processed_files: progress.source_files,
                total_files: 0,
                symbols_found: 0,
            });
        })
        .map_err(AnalysisError::Scan)?;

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

    let worker_count = if files_to_analyze >= 16 {
        thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1)
            .clamp(1, MAX_WORKER_THREADS)
    } else {
        1
    };

    let mut raw_calls = Vec::new();
    if worker_count == 1 {
        let mut parsers = ParserCache::new(options.parse_timeout_micros);
        let mut read_buf = Vec::new();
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

            let file_result =
                analyze_file(&canonical_root, file, options, &mut parsers, &mut read_buf);
            commit_file_result(&mut report, &mut raw_calls, file_result);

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
    } else {
        analyze_parallel(
            &canonical_root,
            &selected_files,
            options,
            cancellation,
            started_at,
            worker_count,
            &mut report,
            &mut raw_calls,
            &mut on_progress,
        );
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
    report.dependencies = crate::dependency::analyze_dependencies_with_root(
        &canonical_root,
        &report.files,
        &report.imports,
        report.stats.imports_found > report.imports.len(),
    );
    report.calls =
        crate::call_graph::resolve_calls(&raw_calls, &report.symbols, &report.dependencies);
    report.stats.truncated |= report.dependencies.stats.truncated;
    Ok(report)
}

#[allow(clippy::too_many_arguments)]
fn analyze_parallel<F>(
    canonical_root: &Path,
    selected_files: &[&ScannedFile],
    options: AnalysisOptions,
    cancellation: &AtomicBool,
    started_at: Instant,
    worker_count: usize,
    report: &mut AnalysisReport,
    raw_calls: &mut Vec<crate::call_graph::RawCallSite>,
    on_progress: &mut F,
) where
    F: FnMut(AnalysisProgress),
{
    let total = selected_files.len();
    let next_index = AtomicUsize::new(0);
    let stop_workers = AtomicBool::new(false);
    let (sender, receiver) = mpsc::sync_channel::<(usize, Result<Option<FileAnalysis>, ()>)>(64);

    thread::scope(|scope| {
        for _ in 0..worker_count {
            let sender = sender.clone();
            let next_index = &next_index;
            let stop_workers = &stop_workers;
            scope.spawn(move || {
                let mut parsers = ParserCache::new(options.parse_timeout_micros);
                let mut read_buf = Vec::new();
                loop {
                    if stop_workers.load(Ordering::Relaxed) || cancellation.load(Ordering::Relaxed)
                    {
                        break;
                    }
                    let index = next_index.fetch_add(1, Ordering::Relaxed);
                    if index >= total {
                        break;
                    }
                    let result = analyze_file(
                        canonical_root,
                        selected_files[index],
                        options,
                        &mut parsers,
                        &mut read_buf,
                    );
                    if sender.send((index, result)).is_err() {
                        break;
                    }
                }
            });
        }
        drop(sender);

        // Buffer out-of-order results until contiguous indices arrive so symbol and import
        // truncation remain 100% deterministic across runs and thread counts.
        let mut pending: Vec<Option<Result<Option<FileAnalysis>, ()>>> = Vec::new();
        pending.resize_with(total, || None);
        let mut next_commit = 0usize;

        while let Ok((index, result)) = receiver.recv() {
            pending[index] = Some(result);
            while next_commit < total {
                let Some(ready) = pending[next_commit].take() else {
                    break;
                };
                if started_at.elapsed() >= options.max_duration {
                    stop_workers.store(true, Ordering::Relaxed);
                    report.stats.files_skipped_by_limit = report
                        .stats
                        .files_skipped_by_limit
                        .saturating_add(total.saturating_sub(next_commit));
                    report.stats.truncated = true;
                    break;
                }
                if cancellation.load(Ordering::Relaxed) {
                    stop_workers.store(true, Ordering::Relaxed);
                    report.stats.cancelled = true;
                    break;
                }
                commit_file_result(report, raw_calls, ready);
                next_commit += 1;
                if next_commit % 32 == 0 || next_commit == total {
                    on_progress(AnalysisProgress {
                        phase: "parsing",
                        processed_files: next_commit,
                        total_files: total,
                        symbols_found: report.stats.symbols_found,
                    });
                }
            }
            if stop_workers.load(Ordering::Relaxed) {
                break;
            }
        }
        drop(receiver);
    });
}

fn commit_file_result(
    report: &mut AnalysisReport,
    raw_calls: &mut Vec<crate::call_graph::RawCallSite>,
    file_result: Result<Option<FileAnalysis>, ()>,
) {
    match file_result {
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
            let _ = append_bounded(
                raw_calls,
                file_result.raw_calls,
                crate::call_graph::MAX_CALL_EDGES * 3,
            );
            report.stats.truncated |= symbols_truncated || imports_truncated;
        }
        Ok(None) => report.stats.files_timed_out += 1,
        Err(()) => report.stats.files_unavailable += 1,
    }
}

struct FileAnalysis {
    symbols: Vec<Symbol>,
    imports: Vec<ImportReference>,
    raw_calls: Vec<crate::call_graph::RawCallSite>,
    has_syntax_errors: bool,
    truncated: bool,
}

#[derive(Clone, Copy)]
enum ParserFlavor {
    TypeScript,
    Tsx,
    JavaScript,
}

struct ParserCache {
    timeout_micros: u64,
    typescript: Option<Parser>,
    tsx: Option<Parser>,
    javascript: Option<Parser>,
}

impl ParserCache {
    fn new(timeout_micros: u64) -> Self {
        Self {
            timeout_micros,
            typescript: None,
            tsx: None,
            javascript: None,
        }
    }

    fn get_or_init(&mut self, flavor: ParserFlavor) -> Result<&mut Parser, ()> {
        let (slot, language): (&mut Option<Parser>, Language) = match flavor {
            ParserFlavor::TypeScript => (
                &mut self.typescript,
                tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            ),
            ParserFlavor::Tsx => (&mut self.tsx, tree_sitter_typescript::LANGUAGE_TSX.into()),
            ParserFlavor::JavaScript => (
                &mut self.javascript,
                tree_sitter_javascript::LANGUAGE.into(),
            ),
        };
        if slot.is_none() {
            let mut parser = Parser::new();
            parser.set_language(&language).map_err(|_| ())?;
            #[allow(deprecated)]
            parser.set_timeout_micros(self.timeout_micros);
            *slot = Some(parser);
        }
        Ok(slot.as_mut().expect("parser slot was just initialized"))
    }
}

fn analyze_file(
    root: &Path,
    file: &ScannedFile,
    options: AnalysisOptions,
    parsers: &mut ParserCache,
    read_buf: &mut Vec<u8>,
) -> Result<Option<FileAnalysis>, ()> {
    let source_path = root.join(&file.relative_path);
    let canonical_path = source_path.canonicalize().map_err(|_| ())?;
    if !canonical_path.starts_with(root) {
        return Err(());
    }
    let metadata = fs::symlink_metadata(&source_path).map_err(|_| ())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(());
    }
    let max_bytes = options.scan.max_file_size_bytes;
    if metadata.len() > max_bytes {
        return Err(());
    }

    read_buf.clear();
    let expected_cap = usize::try_from(metadata.len()).unwrap_or(0);
    if read_buf.capacity() < expected_cap {
        read_buf.reserve(expected_cap - read_buf.capacity());
    }
    let mut handle = File::open(&source_path).map_err(|_| ())?;
    handle
        .by_ref()
        .take(max_bytes.saturating_add(1))
        .read_to_end(read_buf)
        .map_err(|_| ())?;
    if read_buf.len() as u64 > max_bytes {
        return Err(());
    }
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

    if !matches!(
        file.language,
        crate::scanner::SourceLanguage::TypeScript | crate::scanner::SourceLanguage::JavaScript
    ) {
        let source_text = std::str::from_utf8(read_buf.as_slice()).map_err(|_| ())?;
        let (symbols, imports) =
            crate::multi_lang::extract_non_js_file(&file.relative_path, file.language, source_text);
        let raw_calls =
            crate::call_graph::extract_non_js_calls(&file.relative_path, source_text, &symbols);
        shrink_read_buf(read_buf);
        return Ok(Some(FileAnalysis {
            symbols,
            imports,
            raw_calls,
            has_syntax_errors: false,
            truncated: false,
        }));
    }

    let Some(flavor) = flavor_for_file(&file.relative_path) else {
        return Err(());
    };
    let parser = parsers.get_or_init(flavor)?;
    let Some(tree) = parser.parse(read_buf.as_slice(), None) else {
        parser.reset();
        shrink_read_buf(read_buf);
        return Ok(None);
    };

    let mut result = FileAnalysis {
        symbols: Vec::new(),
        imports: Vec::new(),
        raw_calls: Vec::new(),
        has_syntax_errors: tree.root_node().has_error(),
        truncated: false,
    };
    let mut js_calls: Vec<(String, usize)> = Vec::new();
    collect_nodes(
        tree.root_node(),
        read_buf.as_slice(),
        file,
        options.max_ast_nodes_per_file,
        &mut result,
        &mut js_calls,
    );
    for (callee_name, line) in js_calls {
        let caller_symbol =
            crate::call_graph::attribute_caller_symbol(&result.symbols, line).to_owned();
        result.raw_calls.push(crate::call_graph::RawCallSite {
            caller_path: file.relative_path.clone(),
            caller_symbol,
            callee_name,
            line,
        });
    }
    shrink_read_buf(read_buf);
    Ok(Some(result))
}

fn shrink_read_buf(read_buf: &mut Vec<u8>) {
    if read_buf.capacity() > RETAINED_READ_BUFFER_CAP {
        read_buf.clear();
        read_buf.shrink_to(RETAINED_READ_BUFFER_CAP);
    }
}

fn flavor_for_file(path: &str) -> Option<ParserFlavor> {
    let ext = Path::new(path).extension()?.to_str()?;
    if ext.eq_ignore_ascii_case("tsx") {
        Some(ParserFlavor::Tsx)
    } else if ext.eq_ignore_ascii_case("ts")
        || ext.eq_ignore_ascii_case("mts")
        || ext.eq_ignore_ascii_case("cts")
    {
        Some(ParserFlavor::TypeScript)
    } else if ext.eq_ignore_ascii_case("js")
        || ext.eq_ignore_ascii_case("jsx")
        || ext.eq_ignore_ascii_case("mjs")
        || ext.eq_ignore_ascii_case("cjs")
    {
        Some(ParserFlavor::JavaScript)
    } else {
        None
    }
}

fn collect_nodes(
    root: Node<'_>,
    source: &[u8],
    file: &ScannedFile,
    node_limit: usize,
    result: &mut FileAnalysis,
    js_calls: &mut Vec<(String, usize)>,
) {
    let mut cursor = root.walk();
    let mut visited = 0usize;
    'walk: loop {
        visited += 1;
        if visited > node_limit {
            result.truncated = true;
            break;
        }
        let node = cursor.node();
        let kind = node.kind();
        if let Some(symbol) = symbol_for_node(node, kind, source, file) {
            result.symbols.push(symbol);
        }
        if (kind == "call_expression" || kind == "new_expression")
            && js_calls.len() < crate::call_graph::MAX_RAW_CALLS_PER_FILE
        {
            if let Some(callee_name) = crate::call_graph::extract_js_call_name(node, kind, source) {
                js_calls.push((callee_name, node.start_position().row + 1));
            }
        }
        if kind == "import_statement" || kind == "export_statement" {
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
        if cursor.goto_first_child() {
            continue;
        }
        while !cursor.goto_next_sibling() {
            if !cursor.goto_parent() {
                break 'walk;
            }
        }
    }
}

fn symbol_for_node(
    node: Node<'_>,
    kind: &str,
    source: &[u8],
    file: &ScannedFile,
) -> Option<Symbol> {
    let (name_node, symbol_kind) = match kind {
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
        kind: symbol_kind,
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

    #[test]
    fn analyzes_parallel_batches_deterministically() {
        let repository = tempfile::tempdir().expect("temporary repository should be created");
        fs::create_dir_all(repository.path().join("src")).unwrap();
        for index in 0..24 {
            let next = (index + 1) % 24;
            fs::write(
                repository.path().join(format!("src/mod_{index:02}.ts")),
                format!(
                    "import {{ fn_{next:02} }} from './mod_{next:02}';\nexport function fn_{index:02}() {{ return fn_{next:02}(); }}\n"
                ),
            )
            .unwrap();
        }

        let report = analyze_repository(
            repository.path(),
            AnalysisOptions::default(),
            &AtomicBool::new(false),
            |_| {},
        )
        .expect("parallel analysis should complete");

        assert_eq!(report.stats.files_analyzed, 24);
        assert_eq!(report.stats.symbols_found, 24);
        assert_eq!(report.dependencies.stats.internal_dependencies, 24);
        assert_eq!(report.dependencies.stats.circular_dependency_groups, 1);
        let names = report
            .symbols
            .iter()
            .map(|symbol| symbol.name.as_str())
            .collect::<Vec<_>>();
        let expected = (0..24).map(|i| format!("fn_{i:02}")).collect::<Vec<_>>();
        assert_eq!(names, expected);
    }
}
