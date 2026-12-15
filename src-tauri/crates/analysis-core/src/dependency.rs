//! Conservative resolution of relative JavaScript and TypeScript imports.

use std::{
    collections::{HashMap, HashSet},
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

pub fn analyze_dependencies(
    files: &[ScannedFile],
    imports: &[ImportReference],
    imports_truncated: bool,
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
    report.imports.reserve(imports.len().min(MAX_IMPORT_RECORDS));

    let mut base_buf = String::with_capacity(128);
    let mut candidate_buf = String::with_capacity(128);
    let mut internal_links = Vec::<(&str, &str)>::new();

    for reference in imports {
        if !reference.source.starts_with('.') {
            report.stats.external_imports += 1;
            if report.imports.len() < MAX_IMPORT_RECORDS {
                report
                    .imports
                    .push(analyzed_import(reference, ImportResolution::External, None));
            }
            continue;
        }

        let importer_language = file_languages
            .get(reference.relative_path.as_str())
            .copied()
            .unwrap_or(SourceLanguage::JavaScript);
        let Some(target) = resolve_relative(
            &reference.relative_path,
            &reference.source,
            importer_language,
            &known_paths,
            &mut base_buf,
            &mut candidate_buf,
        ) else {
            report.stats.unresolved_local_imports += 1;
            if report.imports.len() < MAX_IMPORT_RECORDS {
                report.imports.push(analyzed_import(
                    reference,
                    ImportResolution::Unresolved,
                    None,
                ));
            }
            continue;
        };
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

    let extensions = match importer_language {
        SourceLanguage::TypeScript => &TS_EXTENSIONS,
        SourceLanguage::JavaScript => &JS_EXTENSIONS,
    };

    if let Some(extension) = Path::new(base_buf.as_str())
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
        return known_paths.get(base_buf.as_str()).copied();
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
