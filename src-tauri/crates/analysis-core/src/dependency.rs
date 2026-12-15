//! Resolution of relative and path-aliased (`tsconfig.json`/`jsconfig.json`)
//! JavaScript and TypeScript imports, plus strongly-connected cycle detection.

use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Component, Path},
};

use crate::{
    analyzer::ImportReference,
    scanner::{ScannedFile, SourceLanguage},
};

const MAX_IMPORT_RECORDS: usize = 50_000;
const MAX_CYCLE_RECORDS: usize = 1_000;
const TS_EXTENSIONS: [&str; 8] = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
const JS_EXTENSIONS: [&str; 8] = ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"];

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct DependencyStats {
    pub imports_processed: usize,
    pub internal_dependencies: usize,
    pub external_imports: usize,
    pub unresolved_local_imports: usize,
    pub circular_dependency_groups: usize,
    pub truncated: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DependencyEdge {
    pub from_path: String,
    pub to_path: String,
    pub source: String,
    pub line: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ImportResolution {
    Internal,
    External,
    Unresolved,
}

impl ImportResolution {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Internal => "internal",
            Self::External => "external",
            Self::Unresolved => "unresolved",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnalyzedImport {
    pub source: String,
    pub relative_path: String,
    pub line: usize,
    pub re_export: bool,
    pub resolution: ImportResolution,
    pub target_path: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CircularDependency {
    pub files: Vec<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct DependencyReport {
    pub stats: DependencyStats,
    pub imports: Vec<AnalyzedImport>,
    pub edges: Vec<DependencyEdge>,
    pub circular_groups: Vec<CircularDependency>,
}

#[derive(Clone, Debug, Default)]
struct PathAliases {
    base_url: Option<String>,
    rules: Vec<AliasRule>,
}

#[derive(Clone, Debug)]
struct AliasRule {
    prefix: String,
    suffix: String,
    has_wildcard: bool,
    targets: Vec<String>,
}

pub fn analyze_dependencies(
    files: &[ScannedFile],
    imports: &[ImportReference],
    imports_truncated: bool,
) -> DependencyReport {
    analyze_dependencies_with_aliases(files, imports, imports_truncated, &PathAliases::default())
}

pub fn analyze_dependencies_with_root(
    root: &Path,
    files: &[ScannedFile],
    imports: &[ImportReference],
    imports_truncated: bool,
) -> DependencyReport {
    let aliases = load_path_aliases(root);
    analyze_dependencies_with_aliases(files, imports, imports_truncated, &aliases)
}

fn analyze_dependencies_with_aliases(
    files: &[ScannedFile],
    imports: &[ImportReference],
    imports_truncated: bool,
    aliases: &PathAliases,
) -> DependencyReport {
    let known_paths = files
        .iter()
        .map(|file| file.relative_path.as_str())
        .collect::<HashSet<_>>();
    let file_languages = files
        .iter()
        .map(|file| (file.relative_path.as_str(), file.language))
        .collect::<HashMap<_, _>>();
    let mut report = DependencyReport::default();
    report.stats.imports_processed = imports.len();
    report.stats.truncated = imports_truncated;
    report
        .imports
        .reserve(imports.len().min(MAX_IMPORT_RECORDS));

    let mut base_buf = String::with_capacity(128);
    let mut candidate_buf = String::with_capacity(128);
    let mut internal_links = Vec::<(&str, &str)>::new();

    for reference in imports {
        let importer_language = file_languages
            .get(reference.relative_path.as_str())
            .copied()
            .unwrap_or(SourceLanguage::JavaScript);

        let resolution_target = if matches!(
            importer_language,
            SourceLanguage::TypeScript | SourceLanguage::JavaScript
        ) {
            if reference.source.starts_with('.') {
                match resolve_relative(
                    &reference.relative_path,
                    &reference.source,
                    importer_language,
                    &known_paths,
                    &mut base_buf,
                    &mut candidate_buf,
                ) {
                    Some(target) => (ImportResolution::Internal, Some(target)),
                    None => (ImportResolution::Unresolved, None),
                }
            } else {
                resolve_aliased(
                    &reference.source,
                    importer_language,
                    aliases,
                    &known_paths,
                    &mut base_buf,
                    &mut candidate_buf,
                )
            }
        } else {
            resolve_non_js_import(
                &reference.relative_path,
                &reference.source,
                importer_language,
                &known_paths,
                &mut base_buf,
                &mut candidate_buf,
            )
        };

        match resolution_target {
            (ImportResolution::Internal, Some(target)) => {
                report.stats.internal_dependencies += 1;
                internal_links.push((reference.relative_path.as_str(), target));
                if report.edges.len() < MAX_IMPORT_RECORDS {
                    report.edges.push(DependencyEdge {
                        from_path: reference.relative_path.clone(),
                        to_path: target.to_owned(),
                        source: reference.source.clone(),
                        line: reference.line,
                    });
                }
                if report.imports.len() < MAX_IMPORT_RECORDS {
                    report.imports.push(analyzed_import(
                        reference,
                        ImportResolution::Internal,
                        Some(target.to_owned()),
                    ));
                }
            }
            (ImportResolution::Unresolved, _) => {
                report.stats.unresolved_local_imports += 1;
                if report.imports.len() < MAX_IMPORT_RECORDS {
                    report.imports.push(analyzed_import(
                        reference,
                        ImportResolution::Unresolved,
                        None,
                    ));
                }
            }
            _ => {
                report.stats.external_imports += 1;
                if report.imports.len() < MAX_IMPORT_RECORDS {
                    report.imports.push(analyzed_import(
                        reference,
                        ImportResolution::External,
                        None,
                    ));
                }
            }
        }
    }

    report.circular_groups = find_cycles(&internal_links);
    report.stats.circular_dependency_groups = report.circular_groups.len();
    if report.stats.circular_dependency_groups > MAX_CYCLE_RECORDS {
        report.stats.truncated = true;
        report.circular_groups.truncate(MAX_CYCLE_RECORDS);
    }
    report
}

fn analyzed_import(
    reference: &ImportReference,
    resolution: ImportResolution,
    target_path: Option<String>,
) -> AnalyzedImport {
    AnalyzedImport {
        source: reference.source.clone(),
        relative_path: reference.relative_path.clone(),
        line: reference.line,
        re_export: reference.re_export,
        resolution,
        target_path,
    }
}

fn resolve_relative<'a>(
    importer: &str,
    source: &str,
    importer_language: SourceLanguage,
    known_paths: &HashSet<&'a str>,
    base_buf: &mut String,
    candidate_buf: &mut String,
) -> Option<&'a str> {
    let importer_parent = Path::new(importer).parent()?;
    if !normalize_joined(importer_parent, Path::new(source), base_buf) {
        return None;
    }
    resolve_candidate(importer_language, known_paths, base_buf, candidate_buf)
}

fn resolve_aliased<'a>(
    source: &str,
    importer_language: SourceLanguage,
    aliases: &PathAliases,
    known_paths: &HashSet<&'a str>,
    base_buf: &mut String,
    candidate_buf: &mut String,
) -> (ImportResolution, Option<&'a str>) {
    let base_dir = aliases.base_url.as_deref().unwrap_or("");
    let mut matched_any_rule = false;

    for rule in &aliases.rules {
        let matched_middle = if rule.has_wildcard {
            if source.len() >= rule.prefix.len() + rule.suffix.len()
                && source.starts_with(&rule.prefix)
                && source.ends_with(&rule.suffix)
            {
                Some(&source[rule.prefix.len()..source.len() - rule.suffix.len()])
            } else {
                None
            }
        } else if source == rule.prefix {
            Some("")
        } else {
            None
        };

        let Some(middle) = matched_middle else {
            continue;
        };
        matched_any_rule = true;

        for target_pattern in &rule.targets {
            let expanded = if rule.has_wildcard {
                target_pattern.replacen('*', middle, 1)
            } else {
                target_pattern.clone()
            };
            if normalize_joined(Path::new(base_dir), Path::new(&expanded), base_buf) {
                if let Some(found) =
                    resolve_candidate(importer_language, known_paths, base_buf, candidate_buf)
                {
                    return (ImportResolution::Internal, Some(found));
                }
            }
        }
    }

    if matched_any_rule {
        return (ImportResolution::Unresolved, None);
    }

    if let Some(base_url) = aliases.base_url.as_deref() {
        if normalize_joined(Path::new(base_url), Path::new(source), base_buf) {
            if let Some(found) =
                resolve_candidate(importer_language, known_paths, base_buf, candidate_buf)
            {
                return (ImportResolution::Internal, Some(found));
            }
        }
    }

    (ImportResolution::External, None)
}

fn resolve_candidate<'a>(
    importer_language: SourceLanguage,
    known_paths: &HashSet<&'a str>,
    base_buf: &str,
    candidate_buf: &mut String,
) -> Option<&'a str> {
    let extensions = match importer_language {
        SourceLanguage::TypeScript => &TS_EXTENSIONS,
        _ => &JS_EXTENSIONS,
    };

    if let Some(extension) = Path::new(base_buf)
        .extension()
        .and_then(|value| value.to_str())
    {
        if importer_language == SourceLanguage::TypeScript
            && (extension.eq_ignore_ascii_case("js")
                || extension.eq_ignore_ascii_case("jsx")
                || extension.eq_ignore_ascii_case("mjs")
                || extension.eq_ignore_ascii_case("cjs"))
        {
            if let Some(prefix_len) = base_buf.len().checked_sub(extension.len()) {
                let prefix = &base_buf[..prefix_len];
                for typescript_extension in ["ts", "tsx", "mts", "cts"] {
                    candidate_buf.clear();
                    candidate_buf.push_str(prefix);
                    candidate_buf.push_str(typescript_extension);
                    if let Some(&matched) = known_paths.get(candidate_buf.as_str()) {
                        return Some(matched);
                    }
                }
            }
        }
        return known_paths.get(base_buf).copied();
    }

    for extension in extensions {
        candidate_buf.clear();
        candidate_buf.push_str(base_buf);
        candidate_buf.push('.');
        candidate_buf.push_str(extension);
        if let Some(&matched) = known_paths.get(candidate_buf.as_str()) {
            return Some(matched);
        }
    }

    for extension in extensions {
        candidate_buf.clear();
        candidate_buf.push_str(base_buf);
        candidate_buf.push_str("/index.");
        candidate_buf.push_str(extension);
        if let Some(&matched) = known_paths.get(candidate_buf.as_str()) {
            return Some(matched);
        }
    }

    None
}

fn resolve_non_js_import<'a>(
    importer: &str,
    source: &str,
    language: SourceLanguage,
    known_paths: &HashSet<&'a str>,
    base_buf: &mut String,
    candidate_buf: &mut String,
) -> (ImportResolution, Option<&'a str>) {
    match language {
        SourceLanguage::Rust => resolve_rust_import(importer, source, known_paths, candidate_buf),
        SourceLanguage::Python => {
            resolve_python_import(importer, source, known_paths, base_buf, candidate_buf)
        }
        SourceLanguage::Cpp => {
            if source.starts_with('.') {
                if let Some(parent) = Path::new(importer).parent() {
                    if normalize_joined(parent, Path::new(source), base_buf) {
                        if let Some(&matched) = known_paths.get(base_buf.as_str()) {
                            return (ImportResolution::Internal, Some(matched));
                        }
                    }
                }
                (ImportResolution::Unresolved, None)
            } else {
                (ImportResolution::External, None)
            }
        }
        SourceLanguage::Go
        | SourceLanguage::Java
        | SourceLanguage::CSharp
        | SourceLanguage::Php => {
            resolve_suffix_or_relative(importer, source, language, known_paths, base_buf)
        }
        SourceLanguage::TypeScript | SourceLanguage::JavaScript => {
            (ImportResolution::External, None)
        }
    }
}

fn resolve_rust_import<'a>(
    importer: &str,
    source: &str,
    known_paths: &HashSet<&'a str>,
    buf: &mut String,
) -> (ImportResolution, Option<&'a str>) {
    let importer_dir = Path::new(importer)
        .parent()
        .and_then(Path::to_str)
        .unwrap_or("");

    if let Some(mod_name) = source.strip_prefix("mod:") {
        let stems: Vec<String> = if importer_dir.is_empty() {
            vec![mod_name.to_owned()]
        } else {
            let mut list = vec![format!("{importer_dir}/{mod_name}")];
            if let Some(file_stem) = Path::new(importer).file_stem().and_then(|s| s.to_str()) {
                if file_stem != "mod" && file_stem != "lib" && file_stem != "main" {
                    list.push(format!("{importer_dir}/{file_stem}/{mod_name}"));
                }
            }
            list
        };
        for stem in stems {
            for candidate in [format!("{stem}.rs"), format!("{stem}/mod.rs")] {
                if let Some(&matched) = known_paths.get(candidate.as_str()) {
                    return (ImportResolution::Internal, Some(matched));
                }
            }
        }
        return (ImportResolution::Unresolved, None);
    }

    let (base_dir, segments): (String, Vec<&str>) =
        if let Some(rest) = source.strip_prefix("crate::") {
            let crate_src = importer
                .find("/src/")
                .map(|idx| &importer[..idx + 4])
                .or_else(|| importer.starts_with("src/").then_some("src"))
                .unwrap_or(importer_dir);
            (crate_src.to_owned(), rest.split("::").collect())
        } else if let Some(rest) = source.strip_prefix("super::") {
            let parent = Path::new(importer_dir)
                .parent()
                .and_then(Path::to_str)
                .unwrap_or("");
            (parent.to_owned(), rest.split("::").collect())
        } else if let Some(rest) = source.strip_prefix("self::") {
            (importer_dir.to_owned(), rest.split("::").collect())
        } else {
            return (ImportResolution::External, None);
        };

    // Walk from longest path prefix down to first segment (since last segments are often symbols).
    for len in (1..=segments.len()).rev() {
        let rel = segments[..len].join("/");
        buf.clear();
        if !base_dir.is_empty() {
            buf.push_str(&base_dir);
            buf.push('/');
        }
        buf.push_str(&rel);
        let rs_file = format!("{buf}.rs");
        if let Some(&matched) = known_paths.get(rs_file.as_str()) {
            if matched != importer {
                return (ImportResolution::Internal, Some(matched));
            }
        }
        let mod_file = format!("{buf}/mod.rs");
        if let Some(&matched) = known_paths.get(mod_file.as_str()) {
            if matched != importer {
                return (ImportResolution::Internal, Some(matched));
            }
        }
    }

    (ImportResolution::External, None)
}

fn resolve_python_import<'a>(
    importer: &str,
    source: &str,
    known_paths: &HashSet<&'a str>,
    base_buf: &mut String,
    candidate_buf: &mut String,
) -> (ImportResolution, Option<&'a str>) {
    let leading_dots = source.bytes().take_while(|&b| b == b'.').count();
    let rest = &source[leading_dots..];
    let module_path = rest.replace('.', "/");

    if leading_dots > 0 {
        let mut dir = Path::new(importer)
            .parent()
            .unwrap_or_else(|| Path::new(""));
        for _ in 1..leading_dots {
            dir = dir.parent().unwrap_or_else(|| Path::new(""));
        }
        if normalize_joined(dir, Path::new(&module_path), base_buf) {
            for suffix in [".py", "/__init__.py"] {
                candidate_buf.clear();
                candidate_buf.push_str(base_buf);
                candidate_buf.push_str(suffix);
                if let Some(&matched) = known_paths.get(candidate_buf.as_str()) {
                    return (ImportResolution::Internal, Some(matched));
                }
            }
        }
        return (ImportResolution::Unresolved, None);
    }

    for prefix in ["", "src/"] {
        for suffix in [".py", "/__init__.py"] {
            candidate_buf.clear();
            candidate_buf.push_str(prefix);
            candidate_buf.push_str(&module_path);
            candidate_buf.push_str(suffix);
            if let Some(&matched) = known_paths.get(candidate_buf.as_str()) {
                return (ImportResolution::Internal, Some(matched));
            }
        }
    }

    (ImportResolution::External, None)
}

fn resolve_suffix_or_relative<'a>(
    importer: &str,
    source: &str,
    language: SourceLanguage,
    known_paths: &HashSet<&'a str>,
    base_buf: &mut String,
) -> (ImportResolution, Option<&'a str>) {
    if source.starts_with('.') {
        if let Some(parent) = Path::new(importer).parent() {
            if normalize_joined(parent, Path::new(source), base_buf) {
                if let Some(&matched) = known_paths.get(base_buf.as_str()) {
                    return (ImportResolution::Internal, Some(matched));
                }
            }
        }
        return (ImportResolution::Unresolved, None);
    }

    let normalized = source.replace(['.', '\\'], "/");
    let ext = match language {
        SourceLanguage::Java => ".java",
        SourceLanguage::CSharp => ".cs",
        SourceLanguage::Php => ".php",
        SourceLanguage::Go => ".go",
        _ => "",
    };

    if language == SourceLanguage::Go {
        // Match Go package path suffix against a directory containing `.go` files.
        let tail = normalized.rsplit('/').take(2).collect::<Vec<_>>();
        let dir_hint = if tail.len() == 2 {
            format!("/{}/{}/", tail[1], tail[0])
        } else {
            format!("/{}/", normalized)
        };
        for &path in known_paths {
            if path != importer
                && path.ends_with(".go")
                && (path.contains(&dir_hint) || path.starts_with(dir_hint.trim_start_matches('/')))
            {
                return (ImportResolution::Internal, Some(path));
            }
        }
        return (ImportResolution::External, None);
    }

    let suffix = format!("/{normalized}{ext}");
    let exact = format!("{normalized}{ext}");
    for &path in known_paths {
        if path != importer && (path == exact || path.ends_with(&suffix)) {
            return (ImportResolution::Internal, Some(path));
        }
    }

    (ImportResolution::External, None)
}

fn load_path_aliases(root: &Path) -> PathAliases {
    let mut aliases = PathAliases::default();
    let mut seen_patterns = HashSet::new();

    for filename in [
        "tsconfig.app.json",
        "tsconfig.json",
        "tsconfig.base.json",
        "jsconfig.json",
    ] {
        let config_path = root.join(filename);
        let Ok(raw) = fs::read_to_string(&config_path) else {
            continue;
        };
        if raw.len() > 64 * 1024 {
            continue;
        }
        let cleaned = strip_jsonc_comments(&raw);
        if aliases.base_url.is_none() {
            aliases.base_url = extract_json_string_field(&cleaned, "baseUrl");
        }
        for (pattern, targets) in extract_tsconfig_paths(&cleaned) {
            if seen_patterns.insert(pattern.clone()) {
                if let Some(star) = pattern.find('*') {
                    aliases.rules.push(AliasRule {
                        prefix: pattern[..star].to_owned(),
                        suffix: pattern[star + 1..].to_owned(),
                        has_wildcard: true,
                        targets,
                    });
                } else {
                    aliases.rules.push(AliasRule {
                        prefix: pattern,
                        suffix: String::new(),
                        has_wildcard: false,
                        targets,
                    });
                }
            }
        }
    }

    // Match more specific alias prefixes first (e.g. `@/components/*` before `@/*`).
    aliases.rules.sort_by(|left, right| {
        right
            .prefix
            .len()
            .cmp(&left.prefix.len())
            .then_with(|| left.has_wildcard.cmp(&right.has_wildcard))
    });
    aliases
}

fn strip_jsonc_comments(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    let mut in_string = false;

    while i < bytes.len() {
        if in_string {
            let b = bytes[i];
            out.push(b as char);
            if b == b'\\' && i + 1 < bytes.len() {
                out.push(bytes[i + 1] as char);
                i += 2;
                continue;
            }
            if b == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if bytes[i] == b'"' {
            in_string = true;
            out.push('"');
            i += 1;
            continue;
        }
        if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            i += 2;
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if bytes[i] == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            continue;
        }
        out.push(bytes[i] as char);
        i += 1;
    }
    out
}

fn read_json_string(bytes: &[u8], start: usize) -> Option<(String, usize)> {
    if start >= bytes.len() || bytes[start] != b'"' {
        return None;
    }
    let mut out = String::new();
    let mut i = start + 1;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\\' && i + 1 < bytes.len() {
            out.push(bytes[i + 1] as char);
            i += 2;
            continue;
        }
        if b == b'"' {
            return Some((out, i + 1));
        }
        out.push(b as char);
        i += 1;
    }
    None
}

fn skip_ws(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    i
}

fn extract_json_string_field(json: &str, key: &str) -> Option<String> {
    let needle = format!("\"{key}\"");
    let pos = json.find(&needle)?;
    let bytes = json.as_bytes();
    let mut i = skip_ws(bytes, pos + needle.len());
    if i >= bytes.len() || bytes[i] != b':' {
        return None;
    }
    i = skip_ws(bytes, i + 1);
    read_json_string(bytes, i).map(|(value, _)| value)
}

fn extract_tsconfig_paths(json: &str) -> Vec<(String, Vec<String>)> {
    let Some(pos) = json.find("\"paths\"") else {
        return Vec::new();
    };
    let bytes = json.as_bytes();
    let mut i = skip_ws(bytes, pos + "\"paths\"".len());
    if i >= bytes.len() || bytes[i] != b':' {
        return Vec::new();
    }
    i = skip_ws(bytes, i + 1);
    if i >= bytes.len() || bytes[i] != b'{' {
        return Vec::new();
    }
    i += 1;

    let mut entries = Vec::new();
    while i < bytes.len() {
        i = skip_ws(bytes, i);
        if i >= bytes.len() || bytes[i] == b'}' {
            break;
        }
        if bytes[i] == b',' {
            i += 1;
            continue;
        }
        let Some((pattern, next)) = read_json_string(bytes, i) else {
            break;
        };
        i = skip_ws(bytes, next);
        if i >= bytes.len() || bytes[i] != b':' {
            break;
        }
        i = skip_ws(bytes, i + 1);
        if i >= bytes.len() || bytes[i] != b'[' {
            break;
        }
        i += 1;

        let mut targets = Vec::new();
        while i < bytes.len() {
            i = skip_ws(bytes, i);
            if i >= bytes.len() || bytes[i] == b']' {
                i = (i + 1).min(bytes.len());
                break;
            }
            if bytes[i] == b',' {
                i += 1;
                continue;
            }
            if let Some((target, next_idx)) = read_json_string(bytes, i) {
                targets.push(target);
                i = next_idx;
            } else {
                break;
            }
        }
        if !targets.is_empty() {
            entries.push((pattern, targets));
        }
    }
    entries
}

fn normalize_joined(base: &Path, suffix: &Path, out: &mut String) -> bool {
    out.clear();
    for path in [base, suffix] {
        for component in path.components() {
            match component {
                Component::Normal(part) => {
                    let Some(part) = part.to_str() else {
                        return false;
                    };
                    if !out.is_empty() {
                        out.push('/');
                    }
                    out.push_str(part);
                }
                Component::CurDir => {}
                Component::ParentDir => {
                    if out.is_empty() {
                        return false;
                    }
                    match out.rfind('/') {
                        Some(slash) => out.truncate(slash),
                        None => out.clear(),
                    }
                }
                Component::RootDir | Component::Prefix(_) => return false,
            }
        }
    }
    !out.is_empty()
}

fn find_cycles(links: &[(&str, &str)]) -> Vec<CircularDependency> {
    if links.is_empty() {
        return Vec::new();
    }

    let mut nodes = Vec::with_capacity(links.len() * 2);
    for &(from, to) in links {
        nodes.push(from);
        nodes.push(to);
    }
    nodes.sort_unstable();
    nodes.dedup();
    let indices = nodes
        .iter()
        .enumerate()
        .map(|(index, path)| (*path, index))
        .collect::<HashMap<_, _>>();
    let mut adjacency = vec![Vec::<usize>::new(); nodes.len()];
    for &(from, to) in links {
        if let (Some(&from_idx), Some(&to_idx)) = (indices.get(from), indices.get(to)) {
            adjacency[from_idx].push(to_idx);
        }
    }
    for neighbors in &mut adjacency {
        neighbors.sort_unstable();
        neighbors.dedup();
    }

    let mut visited = vec![false; nodes.len()];
    let mut order = Vec::with_capacity(nodes.len());
    for root in 0..nodes.len() {
        if visited[root] {
            continue;
        }
        visited[root] = true;
        let mut stack = vec![(root, 0usize)];
        while let Some((node, next_neighbor)) = stack.last_mut() {
            if *next_neighbor >= adjacency[*node].len() {
                let finished = *node;
                stack.pop();
                order.push(finished);
            } else {
                let neighbor = adjacency[*node][*next_neighbor];
                *next_neighbor += 1;
                if !visited[neighbor] {
                    visited[neighbor] = true;
                    stack.push((neighbor, 0));
                }
            }
        }
    }

    let mut reverse = vec![Vec::new(); nodes.len()];
    for (from, targets) in adjacency.iter().enumerate() {
        for target in targets {
            reverse[*target].push(from);
        }
    }

    visited.fill(false);
    let mut cycles = Vec::new();
    for root in order.into_iter().rev() {
        if visited[root] {
            continue;
        }
        visited[root] = true;
        let mut component = Vec::new();
        let mut stack = vec![root];
        while let Some(node) = stack.pop() {
            component.push(node);
            for neighbor in &reverse[node] {
                if !visited[*neighbor] {
                    visited[*neighbor] = true;
                    stack.push(*neighbor);
                }
            }
        }

        let is_self_cycle = component.len() == 1 && adjacency[component[0]].contains(&component[0]);
        if component.len() > 1 || is_self_cycle {
            let mut files = component
                .into_iter()
                .map(|index| nodes[index].to_owned())
                .collect::<Vec<_>>();
            files.sort();
            cycles.push(CircularDependency { files });
        }
    }
    cycles.sort_by(|left, right| left.files.cmp(&right.files));
    cycles
}

#[cfg(test)]
mod tests {
    use super::analyze_dependencies;
    use crate::{
        analyzer::ImportReference,
        scanner::{ScannedFile, SourceLanguage},
    };

    fn file(path: &str) -> ScannedFile {
        ScannedFile {
            relative_path: path.to_owned(),
            language: SourceLanguage::TypeScript,
            size_bytes: 10,
            modified_at_unix_ms: None,
            parse_eligible: true,
        }
    }

    fn import(from: &str, source: &str) -> ImportReference {
        ImportReference {
            source: source.to_owned(),
            relative_path: from.to_owned(),
            line: 1,
            re_export: false,
        }
    }

    #[test]
    fn resolves_relative_imports_and_reports_cycles_and_unresolved_paths() {
        let files = vec![
            file("src/a.ts"),
            file("src/b.ts"),
            file("src/features/index.ts"),
        ];
        let imports = vec![
            import("src/a.ts", "./b"),
            import("src/b.ts", "./a.js"),
            import("src/a.ts", "react"),
            import("src/features/index.ts", "./missing"),
        ];
        let report = analyze_dependencies(&files, &imports, false);

        assert_eq!(report.stats.internal_dependencies, 2);
        assert_eq!(report.stats.external_imports, 1);
        assert_eq!(report.stats.unresolved_local_imports, 1);
        assert_eq!(report.stats.circular_dependency_groups, 1);
        assert_eq!(
            report.circular_groups[0].files,
            vec!["src/a.ts", "src/b.ts"]
        );
    }

    #[test]
    fn resolves_index_modules_and_flags_import_sample_truncation() {
        let files = vec![file("src/app.ts"), file("src/utils/index.ts")];
        let imports = vec![import("src/app.ts", "./utils")];
        let report = analyze_dependencies(&files, &imports, true);

        assert_eq!(report.edges[0].to_path, "src/utils/index.ts");
        assert!(report.stats.truncated);
    }

    #[test]
    fn javascript_imports_prefer_javascript_files_when_extensions_match() {
        let mut javascript = file("src/entry.js");
        javascript.language = SourceLanguage::JavaScript;
        let mut javascript_target = file("src/shared.js");
        javascript_target.language = SourceLanguage::JavaScript;
        let typescript_target = file("src/shared.ts");
        let files = vec![javascript, javascript_target, typescript_target];
        let imports = vec![import("src/entry.js", "./shared.js")];

        let report = analyze_dependencies(&files, &imports, false);
        assert_eq!(report.edges[0].to_path, "src/shared.js");
    }

    #[test]
    fn resolves_tsconfig_path_aliases_and_baseurl() {
        let dir = tempfile::tempdir().expect("tempdir should create");
        std::fs::write(
            dir.path().join("tsconfig.json"),
            r#"{
              // JSONC comment
              "compilerOptions": {
                "baseUrl": ".",
                "paths": {
                  "@/*": ["./src/*"]
                }
              }
            }"#,
        )
        .expect("tsconfig should write");

        let files = vec![
            file("src/App.tsx"),
            file("src/lib/api.ts"),
            file("src/utils/index.ts"),
        ];
        let imports = vec![
            import("src/App.tsx", "@/lib/api"),
            import("src/App.tsx", "@/utils"),
            import("src/App.tsx", "@/missing"),
            import("src/App.tsx", "react"),
        ];

        let report = super::analyze_dependencies_with_root(dir.path(), &files, &imports, false);
        assert_eq!(report.stats.internal_dependencies, 2);
        assert_eq!(report.stats.unresolved_local_imports, 1);
        assert_eq!(report.stats.external_imports, 1);
        assert_eq!(report.edges[0].to_path, "src/lib/api.ts");
        assert_eq!(report.edges[1].to_path, "src/utils/index.ts");
    }

    #[test]
    fn does_not_report_a_cycle_for_a_directed_acyclic_graph() {
        let files = vec![file("src/a.ts"), file("src/b.ts"), file("src/c.ts")];
        let imports = vec![
            import("src/a.ts", "./b"),
            import("src/a.ts", "./c"),
            import("src/b.ts", "./c"),
        ];
        let report = analyze_dependencies(&files, &imports, false);
        assert_eq!(report.stats.circular_dependency_groups, 0);
    }
}
