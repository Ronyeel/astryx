//! Conservative resolution of relative JavaScript and TypeScript imports.

use std::{
    collections::{HashMap, HashSet},
    path::{Component, Path, PathBuf},
};

use crate::{
    analyzer::ImportReference,
    scanner::{ScannedFile, SourceLanguage},
};

const MAX_IMPORT_RECORDS: usize = 50_000;
const MAX_CYCLE_RECORDS: usize = 1_000;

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
    let mut known_paths = files
        .iter()
        .map(|file| file.relative_path.as_str())
        .collect::<Vec<_>>();
    known_paths.sort_unstable();
    let file_languages = files
        .iter()
        .map(|file| (file.relative_path.as_str(), file.language))
        .collect::<HashMap<_, _>>();
    let mut report = DependencyReport::default();
    report.stats.imports_processed = imports.len();
    report.stats.truncated = imports_truncated;

    // Borrow the already-owned paths while building the temporary graph.
    // This avoids duplicating every path in multiple tree nodes during analysis.
    let mut graph = HashMap::<&str, HashSet<&str>>::new();
    for reference in imports {
        if !reference.source.starts_with('.') {
            report.stats.external_imports += 1;
            report
                .imports
                .push(analyzed_import(reference, ImportResolution::External, None));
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
        ) else {
            report.stats.unresolved_local_imports += 1;
            report.imports.push(analyzed_import(
                reference,
                ImportResolution::Unresolved,
                None,
            ));
            continue;
        };
        report.stats.internal_dependencies += 1;
        graph
            .entry(reference.relative_path.as_str())
            .or_default()
            .insert(target);
        report.edges.push(DependencyEdge {
            from_path: reference.relative_path.clone(),
            to_path: target.to_owned(),
            source: reference.source.clone(),
            line: reference.line,
        });
        report.imports.push(analyzed_import(
            reference,
            ImportResolution::Internal,
            Some(target.to_owned()),
        ));
    }

    report.circular_groups = find_cycles(&graph);
    report.stats.circular_dependency_groups = report.circular_groups.len();
    report.imports.truncate(MAX_IMPORT_RECORDS);
    report.edges.truncate(MAX_IMPORT_RECORDS);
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
    known_paths: &'a [&'a str],
) -> Option<&'a str> {
    let importer_parent = Path::new(importer).parent()?;
    let joined = importer_parent.join(source);
    let normalized = normalize_relative(&joined)?;

    let mut candidates = Vec::new();
    let extensions = match importer_language {
        SourceLanguage::TypeScript => ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"],
        SourceLanguage::JavaScript => ["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"],
    };
    let extension = Path::new(&normalized)
        .extension()
        .and_then(|value| value.to_str());
    if let Some(extension) = extension {
        if let Some(stem) = Path::new(&normalized)
            .file_stem()
            .and_then(|value| value.to_str())
        {
            let parent = Path::new(&normalized)
                .parent()
                .unwrap_or_else(|| Path::new(""));
            if importer_language == SourceLanguage::TypeScript
                && matches!(
                    extension.to_ascii_lowercase().as_str(),
                    "js" | "jsx" | "mjs" | "cjs"
                )
            {
                for typescript_extension in ["ts", "tsx", "mts", "cts"] {
                    candidates.push(parent.join(format!("{stem}.{typescript_extension}")));
                }
            }
        }
        candidates.push(PathBuf::from(&normalized));
    } else {
        for extension in extensions {
            candidates.push(PathBuf::from(format!("{normalized}.{extension}")));
        }
        for extension in extensions {
            candidates.push(PathBuf::from(&normalized).join(format!("index.{extension}")));
        }
    }

    for candidate in candidates {
        let Some(candidate) = normalize_relative(&candidate) else {
            continue;
        };
        if let Ok(index) = known_paths.binary_search_by(|known| known.cmp(&candidate.as_str())) {
            return known_paths.get(index).copied();
        }
    }
    None
}

fn normalize_relative(path: &Path) -> Option<String> {
    let mut parts = Vec::<String>::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => parts.push(part.to_str()?.to_owned()),
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop()?;
            }
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn find_cycles(graph: &HashMap<&str, HashSet<&str>>) -> Vec<CircularDependency> {
    let mut nodes = graph.keys().copied().collect::<Vec<_>>();
    nodes.extend(graph.values().flat_map(|targets| targets.iter().copied()));
    nodes.sort_unstable();
    nodes.dedup();
    let indices = nodes
        .iter()
        .enumerate()
        .map(|(index, path)| (*path, index))
        .collect::<HashMap<_, _>>();
    let adjacency = nodes
        .iter()
        .map(|path| {
            let mut neighbors = graph
                .get(path)
                .into_iter()
                .flat_map(|targets| targets.iter())
                .filter_map(|target| indices.get(target).copied())
                .collect::<Vec<_>>();
            neighbors.sort_unstable();
            neighbors
        })
        .collect::<Vec<_>>();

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
