use std::{
    error::Error,
    ffi::OsStr,
    fmt,
    path::{Component, Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
    time::UNIX_EPOCH,
};

use ignore::{DirEntry, WalkBuilder};

const EXCLUDED_DIRECTORY_NAMES: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "bower_components",
    "vendor",
    "target",
    "dist",
    "build",
    "out",
    "coverage",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    "storybook-static",
    "__pycache__",
    ".venv",
    "venv",
    "pods",
    "secrets",
    ".secrets",
    "credentials",
];

const EXACT_SENSITIVE_FILE_NAMES: &[&str] = &[
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    "credentials",
    "credentials.json",
    "secrets.json",
    "secrets.yaml",
    "secrets.yml",
    "terraform.tfstate",
];

const SENSITIVE_EXTENSIONS: &[&str] = &["pem", "key", "p12", "pfx", "jks", "keystore"];

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum SourceLanguage {
    TypeScript,
    JavaScript,
    Rust,
    Python,
    Go,
    Java,
    Cpp,
    CSharp,
    Php,
}

impl SourceLanguage {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::TypeScript => "typescript",
            Self::JavaScript => "javascript",
            Self::Rust => "rust",
            Self::Python => "python",
            Self::Go => "go",
            Self::Java => "java",
            Self::Cpp => "cpp",
            Self::CSharp => "csharp",
            Self::Php => "php",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScannedFile {
    pub relative_path: String,
    pub language: SourceLanguage,
    pub size_bytes: u64,
    pub modified_at_unix_ms: Option<u64>,
    pub parse_eligible: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ScanProgress {
    pub visited_entries: usize,
    pub source_files: usize,
    pub skipped_entries: usize,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ScanStats {
    pub visited_entries: usize,
    pub visited_directories: usize,
    pub source_files: usize,
    pub parse_eligible_files: usize,
    pub oversized_files: usize,
    pub sensitive_files: usize,
    pub symlinks_skipped: usize,
    pub inaccessible_entries: usize,
    pub unsupported_paths: usize,
    pub total_source_bytes: u64,
    pub truncated: bool,
    pub cancelled: bool,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ScanReport {
    pub files: Vec<ScannedFile>,
    pub stats: ScanStats,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScanOptions {
    pub max_entries: usize,
    pub max_source_files: usize,
    pub max_file_size_bytes: u64,
}

impl Default for ScanOptions {
    fn default() -> Self {
        Self {
            max_entries: 500_000,
            max_source_files: 100_000,
            max_file_size_bytes: 2 * 1024 * 1024,
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum ScanError {
    InvalidRoot,
    InvalidOptions,
}

impl fmt::Display for ScanError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidRoot => formatter.write_str("scan root is not an accessible directory"),
            Self::InvalidOptions => formatter.write_str("scan limits must be greater than zero"),
        }
    }
}

impl Error for ScanError {}

pub fn scan_repository<F>(
    root: &Path,
    options: ScanOptions,
    cancellation: &AtomicBool,
    on_progress: F,
) -> Result<ScanReport, ScanError>
where
    F: FnMut(ScanProgress),
{
    scan_repository_with_root(root, options, cancellation, on_progress).map(|(report, _)| report)
}

pub(crate) fn scan_repository_with_root<F>(
    root: &Path,
    options: ScanOptions,
    cancellation: &AtomicBool,
    mut on_progress: F,
) -> Result<(ScanReport, PathBuf), ScanError>
where
    F: FnMut(ScanProgress),
{
    if options.max_entries == 0 || options.max_source_files == 0 {
        return Err(ScanError::InvalidOptions);
    }

    let root = root.canonicalize().map_err(|_| ScanError::InvalidRoot)?;
    if !root.is_dir() {
        return Err(ScanError::InvalidRoot);
    }

    let mut builder = WalkBuilder::new(&root);
    builder
        .hidden(false)
        .follow_links(false)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(false)
        .parents(true)
        .require_git(false)
        .filter_entry({
            let root = root.clone();
            move |entry| should_descend(&root, entry)
        });

    let mut report = ScanReport::default();
    for item in builder.build() {
        if cancellation.load(Ordering::Relaxed) {
            report.stats.cancelled = true;
            break;
        }

        report.stats.visited_entries = report.stats.visited_entries.saturating_add(1);
        if report.stats.visited_entries > options.max_entries {
            report.stats.truncated = true;
            break;
        }

        let entry = match item {
            Ok(entry) => entry,
            Err(_) => {
                report.stats.inaccessible_entries =
                    report.stats.inaccessible_entries.saturating_add(1);
                emit_progress(&report.stats, &mut on_progress);
                continue;
            }
        };

        let file_type = match entry.file_type() {
            Some(file_type) => file_type,
            None => {
                report.stats.inaccessible_entries =
                    report.stats.inaccessible_entries.saturating_add(1);
                emit_progress(&report.stats, &mut on_progress);
                continue;
            }
        };

        if entry.path() == root {
            if file_type.is_dir() {
                report.stats.visited_directories =
                    report.stats.visited_directories.saturating_add(1);
            }
            emit_progress(&report.stats, &mut on_progress);
            continue;
        }

        if file_type.is_symlink() {
            report.stats.symlinks_skipped = report.stats.symlinks_skipped.saturating_add(1);
            emit_progress(&report.stats, &mut on_progress);
            continue;
        }

        if file_type.is_dir() {
            report.stats.visited_directories = report.stats.visited_directories.saturating_add(1);
            emit_progress(&report.stats, &mut on_progress);
            continue;
        }

        if !file_type.is_file() {
            emit_progress(&report.stats, &mut on_progress);
            continue;
        }

        if is_sensitive_file(entry.file_name()) {
            report.stats.sensitive_files = report.stats.sensitive_files.saturating_add(1);
            emit_progress(&report.stats, &mut on_progress);
            continue;
        }

        let Some(language) = language_for_path(entry.path()) else {
            emit_progress(&report.stats, &mut on_progress);
            continue;
        };

        if is_generated_source(entry.file_name()) {
            emit_progress(&report.stats, &mut on_progress);
            continue;
        }

        if report.stats.source_files >= options.max_source_files {
            report.stats.truncated = true;
            break;
        }

        let relative_path = match relative_path(&root, entry.path()) {
            Some(path) => path,
            None => {
                report.stats.unsupported_paths = report.stats.unsupported_paths.saturating_add(1);
                emit_progress(&report.stats, &mut on_progress);
                continue;
            }
        };

        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(_) => {
                report.stats.inaccessible_entries =
                    report.stats.inaccessible_entries.saturating_add(1);
                emit_progress(&report.stats, &mut on_progress);
                continue;
            }
        };

        let size_bytes = metadata.len();
        let parse_eligible = size_bytes <= options.max_file_size_bytes;
        report.stats.source_files = report.stats.source_files.saturating_add(1);
        if parse_eligible {
            report.stats.parse_eligible_files = report.stats.parse_eligible_files.saturating_add(1);
        } else {
            report.stats.oversized_files = report.stats.oversized_files.saturating_add(1);
        }
        report.stats.total_source_bytes =
            report.stats.total_source_bytes.saturating_add(size_bytes);

        let modified_at_unix_ms = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX));

        report.files.push(ScannedFile {
            relative_path,
            language,
            size_bytes,
            modified_at_unix_ms,
            parse_eligible,
        });
        emit_progress(&report.stats, &mut on_progress);
    }

    report
        .files
        .sort_unstable_by(|left, right| left.relative_path.cmp(&right.relative_path));
    on_progress(ScanProgress {
        visited_entries: report.stats.visited_entries,
        source_files: report.stats.source_files,
        skipped_entries: skipped_count(&report.stats),
    });

    Ok((report, root))
}

fn should_descend(root: &Path, entry: &DirEntry) -> bool {
    if entry.path() == root {
        return true;
    }

    match entry.file_type() {
        Some(file_type) if file_type.is_dir() => !is_excluded_directory(entry.file_name()),
        Some(_) | None => true,
    }
}

fn is_excluded_directory(name: &OsStr) -> bool {
    let name = name.to_string_lossy();
    EXCLUDED_DIRECTORY_NAMES
        .iter()
        .any(|excluded| name.eq_ignore_ascii_case(excluded))
}

fn is_sensitive_file(name: &OsStr) -> bool {
    let name = name.to_string_lossy();
    if starts_with_ignore_ascii_case(&name, ".env")
        || EXACT_SENSITIVE_FILE_NAMES
            .iter()
            .any(|sensitive| name.eq_ignore_ascii_case(sensitive))
    {
        return true;
    }

    if let Some(extension) = Path::new(name.as_ref()).extension().and_then(OsStr::to_str) {
        if SENSITIVE_EXTENSIONS
            .iter()
            .any(|sensitive| extension.eq_ignore_ascii_case(sensitive))
        {
            return true;
        }
    }

    ends_with_ignore_ascii_case(&name, ".secret")
        || ends_with_ignore_ascii_case(&name, ".secret.json")
}

fn language_for_path(path: &Path) -> Option<SourceLanguage> {
    let extension = path.extension()?.to_str()?;
    if extension.eq_ignore_ascii_case("ts")
        || extension.eq_ignore_ascii_case("tsx")
        || extension.eq_ignore_ascii_case("mts")
        || extension.eq_ignore_ascii_case("cts")
    {
        Some(SourceLanguage::TypeScript)
    } else if extension.eq_ignore_ascii_case("js")
        || extension.eq_ignore_ascii_case("jsx")
        || extension.eq_ignore_ascii_case("mjs")
        || extension.eq_ignore_ascii_case("cjs")
    {
        Some(SourceLanguage::JavaScript)
    } else if extension.eq_ignore_ascii_case("rs") {
        Some(SourceLanguage::Rust)
    } else if extension.eq_ignore_ascii_case("py") || extension.eq_ignore_ascii_case("pyi") {
        Some(SourceLanguage::Python)
    } else if extension.eq_ignore_ascii_case("go") {
        Some(SourceLanguage::Go)
    } else if extension.eq_ignore_ascii_case("java") {
        Some(SourceLanguage::Java)
    } else if extension.eq_ignore_ascii_case("c")
        || extension.eq_ignore_ascii_case("h")
        || extension.eq_ignore_ascii_case("cc")
        || extension.eq_ignore_ascii_case("cpp")
        || extension.eq_ignore_ascii_case("cxx")
        || extension.eq_ignore_ascii_case("hh")
        || extension.eq_ignore_ascii_case("hpp")
        || extension.eq_ignore_ascii_case("hxx")
    {
        Some(SourceLanguage::Cpp)
    } else if extension.eq_ignore_ascii_case("cs") {
        Some(SourceLanguage::CSharp)
    } else if extension.eq_ignore_ascii_case("php") {
        Some(SourceLanguage::Php)
    } else {
        None
    }
}

fn is_generated_source(name: &OsStr) -> bool {
    let name = name.to_string_lossy();
    const SUFFIXES: &[&str] = &[
        ".min.js",
        ".min.jsx",
        ".min.mjs",
        ".min.cjs",
        ".generated.ts",
        ".generated.tsx",
        ".generated.js",
        ".generated.jsx",
        ".gen.ts",
        ".gen.tsx",
        ".gen.js",
        ".gen.jsx",
    ];
    SUFFIXES
        .iter()
        .any(|suffix| ends_with_ignore_ascii_case(&name, suffix))
}

#[inline]
fn starts_with_ignore_ascii_case(value: &str, prefix: &str) -> bool {
    value
        .get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

#[inline]
fn ends_with_ignore_ascii_case(value: &str, suffix: &str) -> bool {
    value
        .len()
        .checked_sub(suffix.len())
        .and_then(|start| value.get(start..))
        .is_some_and(|tail| tail.eq_ignore_ascii_case(suffix))
}

fn relative_path(root: &Path, path: &Path) -> Option<String> {
    let relative = path.strip_prefix(root).ok()?;
    let mut normalized = String::new();
    for component in relative.components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_str()?;
                if !normalized.is_empty() {
                    normalized.push('/');
                }
                normalized.push_str(part);
            }
            _ => return None,
        }
    }
    (!normalized.is_empty()).then_some(normalized)
}

fn emit_progress<F>(stats: &ScanStats, callback: &mut F)
where
    F: FnMut(ScanProgress),
{
    if stats.visited_entries % 256 == 0 {
        callback(ScanProgress {
            visited_entries: stats.visited_entries,
            source_files: stats.source_files,
            skipped_entries: skipped_count(stats),
        });
    }
}

fn skipped_count(stats: &ScanStats) -> usize {
    stats
        .oversized_files
        .saturating_add(stats.sensitive_files)
        .saturating_add(stats.symlinks_skipped)
        .saturating_add(stats.inaccessible_entries)
        .saturating_add(stats.unsupported_paths)
}

#[cfg(test)]
mod tests {
    use std::{fs, sync::atomic::AtomicBool};

    use super::{scan_repository, ScanOptions, SourceLanguage};

    #[test]
    fn scans_supported_sources_and_respects_ignore_and_safety_filters() {
        let repository = tempfile::tempdir().expect("repository tempdir should be created");
        fs::create_dir_all(repository.path().join("src")).unwrap();
        fs::create_dir_all(repository.path().join("node_modules/pkg")).unwrap();
        fs::create_dir_all(repository.path().join("dist")).unwrap();
        fs::create_dir_all(repository.path().join("secrets")).unwrap();
        fs::write(
            repository.path().join(".gitignore"),
            "ignored/\n*.generated.ts\n",
        )
        .unwrap();
        fs::create_dir_all(repository.path().join("ignored")).unwrap();
        fs::write(repository.path().join("src/main.ts"), "x").unwrap();
        fs::write(repository.path().join("src/view.tsx"), "x").unwrap();
        fs::write(repository.path().join("src/tool.mjs"), "x").unwrap();
        fs::write(repository.path().join("src/large.ts"), "0123456789").unwrap();
        fs::write(repository.path().join("src/skip.generated.ts"), "generated").unwrap();
        fs::write(repository.path().join("src/skip.min.js"), "minified").unwrap();
        fs::write(repository.path().join("src/readme.md"), "not source").unwrap();
        fs::write(repository.path().join(".env.local"), "SECRET=value").unwrap();
        fs::write(repository.path().join("credentials.json"), "{}").unwrap();
        fs::write(
            repository.path().join("secrets/private.ts"),
            "secret source",
        )
        .unwrap();
        fs::write(repository.path().join("ignored/hidden.ts"), "ignored").unwrap();
        fs::write(repository.path().join("dist/output.js"), "generated output").unwrap();
        fs::write(
            repository.path().join("node_modules/pkg/index.js"),
            "third party",
        )
        .unwrap();

        let report = scan_repository(
            repository.path(),
            ScanOptions {
                max_file_size_bytes: 5,
                ..ScanOptions::default()
            },
            &AtomicBool::new(false),
            |_| {},
        )
        .expect("valid repository should scan");

        let paths = report
            .files
            .iter()
            .map(|file| file.relative_path.as_str())
            .collect::<Vec<_>>();
        assert_eq!(
            paths,
            vec![
                "src/large.ts",
                "src/main.ts",
                "src/tool.mjs",
                "src/view.tsx"
            ]
        );
        assert_eq!(report.stats.source_files, 4);
        assert_eq!(report.stats.parse_eligible_files, 3);
        assert_eq!(report.stats.oversized_files, 1);
        assert_eq!(report.stats.sensitive_files, 2);
        assert!(report.files.iter().any(|file| {
            file.relative_path == "src/tool.mjs" && file.language == SourceLanguage::JavaScript
        }));
    }

    #[test]
    fn does_not_follow_symlinks_outside_the_repository() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;

            let repository = tempfile::tempdir().expect("repository tempdir should be created");
            let external = tempfile::tempdir().expect("external tempdir should be created");
            fs::write(
                external.path().join("outside.ts"),
                "export const outside = true;",
            )
            .unwrap();
            symlink(external.path(), repository.path().join("external-link")).unwrap();

            let report = scan_repository(
                repository.path(),
                ScanOptions::default(),
                &AtomicBool::new(false),
                |_| {},
            )
            .expect("valid repository should scan");

            assert!(report.files.is_empty());
            assert!(!report
                .files
                .iter()
                .any(|file| file.relative_path.contains("outside.ts")));
        }
    }

    #[test]
    fn cancellation_returns_a_partial_report_without_scanning_entries() {
        let repository = tempfile::tempdir().expect("repository tempdir should be created");
        fs::write(
            repository.path().join("index.ts"),
            "export const value = 1;",
        )
        .unwrap();
        let cancellation = AtomicBool::new(true);

        let report = scan_repository(
            repository.path(),
            ScanOptions::default(),
            &cancellation,
            |_| {},
        )
        .expect("cancellation should return a partial report");

        assert!(report.stats.cancelled);
        assert!(report.files.is_empty());
    }

    #[test]
    fn rejects_invalid_limits_and_missing_roots() {
        let repository = tempfile::tempdir().expect("repository tempdir should be created");
        let invalid_limits = ScanOptions {
            max_entries: 0,
            ..ScanOptions::default()
        };
        assert!(scan_repository(
            repository.path(),
            invalid_limits,
            &AtomicBool::new(false),
            |_| {},
        )
        .is_err());

        assert!(scan_repository(
            &repository.path().join("missing"),
            ScanOptions::default(),
            &AtomicBool::new(false),
            |_| {},
        )
        .is_err());
    }

    #[test]
    fn caps_work_and_marks_the_report_truncated() {
        let repository = tempfile::tempdir().expect("repository tempdir should be created");
        for name in ["a.ts", "b.ts", "c.ts"] {
            fs::write(repository.path().join(name), "export {};").unwrap();
        }

        let report = scan_repository(
            repository.path(),
            ScanOptions {
                max_source_files: 2,
                ..ScanOptions::default()
            },
            &AtomicBool::new(false),
            |_| {},
        )
        .expect("valid repository should scan");

        assert_eq!(report.stats.source_files, 2);
        assert!(report.stats.truncated);
    }
}
