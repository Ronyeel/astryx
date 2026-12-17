//! Real-time project file watcher and bounded read-only pre-commit (`git`) reader.
//!
//! Uses OS-native filesystem notifications (`notify`: inotify / FSEvents /
//! ReadDirectoryChangesW) with automatic fallback to a lightweight metadata
//! poller if OS watch limits are exceeded, and enforces a strict 2.5s timeout
//! on `git status` / `git diff` subprocesses.

use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicU64, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant, UNIX_EPOCH},
};

use notify::{EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::{project_store, AppState};

const FALLBACK_POLL_INTERVAL: Duration = Duration::from_millis(2_000);
const DEBOUNCE_DELAY: Duration = Duration::from_millis(400);
const GIT_TIMEOUT: Duration = Duration::from_millis(2_500);
const MAX_WATCHED_FILES: usize = 12_000;
const MAX_WATCH_DEPTH: usize = 16;
const MAX_DIFF_CHARS: usize = 6_000;
const MAX_STATUS_FILES: usize = 25;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".turbo",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    "vendor",
    "coverage",
    ".idea",
    ".gradle",
    "bin",
    "obj",
];

const SUPPORTED_EXTENSIONS: &[&str] = &[
    "ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs", "rs", "py", "go", "java", "c", "h", "cc",
    "cpp", "cxx", "hpp", "hh", "hxx", "cs", "php",
];

#[derive(Default)]
pub(crate) struct LiveWatcher {
    generation: Arc<AtomicU64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectFilesChangedEvent {
    pub project_id: String,
    pub changed_paths: Vec<String>,
}

#[derive(Clone, Debug, Default)]
pub struct UncommittedChanges {
    pub changed_files: Vec<String>,
    pub status_lines: Vec<String>,
    pub diff_excerpt: String,
    pub diff_truncated: bool,
}

impl UncommittedChanges {
    pub fn is_empty(&self) -> bool {
        self.status_lines.is_empty() && self.diff_excerpt.trim().is_empty()
    }
}

#[tauri::command]
pub async fn watch_project(
    app: AppHandle,
    state: State<'_, AppState>,
    project_id: Option<String>,
) -> Result<(), String> {
    let next_gen = state.live_watcher.generation.fetch_add(1, Ordering::SeqCst) + 1;

    let Some(project_id) = project_id else {
        return Ok(());
    };

    let project = project_store::get_validated(&state.database, &project_id)
        .await
        .map_err(|_| "The selected project is unavailable.".to_owned())?;
    let root = PathBuf::from(project.canonical_path);
    let generation = Arc::clone(&state.live_watcher.generation);

    std::thread::Builder::new()
        .name("astryx-live-watch".to_owned())
        .spawn(move || {
            if !run_os_event_watcher(&app, &project_id, &root, &generation, next_gen) {
                tracing::debug!("Falling back to metadata polling watcher");
                run_polling_watcher(&app, &project_id, &root, &generation, next_gen);
            }
        })
        .map_err(|_| "Could not start live file watcher.".to_owned())?;

    Ok(())
}

fn run_os_event_watcher(
    app: &AppHandle,
    project_id: &str,
    root: &Path,
    generation: &Arc<AtomicU64>,
    expected_gen: u64,
) -> bool {
    let (tx, rx) = mpsc::channel::<notify::Result<notify::Event>>();
    let Ok(mut watcher) = notify::recommended_watcher(move |res| {
        let _ = tx.send(res);
    }) else {
        return false;
    };

    if watcher.watch(root, RecursiveMode::Recursive).is_err() {
        return false;
    }

    let mut pending: HashSet<String> = HashSet::new();
    let mut deadline: Option<Instant> = None;

    while generation.load(Ordering::SeqCst) == expected_gen {
        let timeout = match deadline {
            Some(dl) => dl
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(250)),
            None => Duration::from_millis(500),
        };

        match rx.recv_timeout(timeout) {
            Ok(Ok(event)) => {
                if matches!(
                    event.kind,
                    EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                ) {
                    for path in event.paths {
                        if let Some(rel) = normalize_watched_path(root, &path) {
                            pending.insert(rel);
                        }
                    }
                    if !pending.is_empty() {
                        deadline = Some(Instant::now() + DEBOUNCE_DELAY);
                    }
                }
            }
            Ok(Err(_)) => {}
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }

        if let Some(dl) = deadline {
            if Instant::now() >= dl && !pending.is_empty() {
                let mut changed: Vec<String> = pending.drain().collect();
                changed.sort();
                changed.truncate(50);
                deadline = None;
                let _ = app.emit(
                    "project://files-changed",
                    ProjectFilesChangedEvent {
                        project_id: project_id.to_owned(),
                        changed_paths: changed,
                    },
                );
            }
        }
    }

    true
}

fn normalize_watched_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    for component in rel.components() {
        let name = component.as_os_str().to_string_lossy();
        if IGNORED_DIRS.iter().any(|ignored| *ignored == name) {
            return None;
        }
    }
    let ext_ok = rel
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            SUPPORTED_EXTENSIONS
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(ext))
        });
    if !ext_ok {
        return None;
    }
    Some(rel.to_string_lossy().replace('\\', "/"))
}

fn run_polling_watcher(
    app: &AppHandle,
    project_id: &str,
    root: &Path,
    generation: &Arc<AtomicU64>,
    expected_gen: u64,
) {
    let mut baseline = snapshot_source_tree(root);
    while generation.load(Ordering::SeqCst) == expected_gen {
        std::thread::sleep(FALLBACK_POLL_INTERVAL);
        if generation.load(Ordering::SeqCst) != expected_gen {
            break;
        }
        let current = snapshot_source_tree(root);
        let mut changed = diff_snapshots(&baseline, &current);
        if changed.is_empty() {
            continue;
        }
        std::thread::sleep(DEBOUNCE_DELAY);
        if generation.load(Ordering::SeqCst) != expected_gen {
            break;
        }
        let settled = snapshot_source_tree(root);
        let settled_changed = diff_snapshots(&baseline, &settled);
        if !settled_changed.is_empty() {
            changed = settled_changed;
        }
        baseline = settled;
        changed.truncate(50);
        let _ = app.emit(
            "project://files-changed",
            ProjectFilesChangedEvent {
                project_id: project_id.to_owned(),
                changed_paths: changed,
            },
        );
    }
}

type FileFingerprint = (u64, u128);

fn snapshot_source_tree(root: &Path) -> HashMap<String, FileFingerprint> {
    let mut map = HashMap::new();
    walk_tree(root, root, 0, &mut map);
    map
}

fn walk_tree(root: &Path, dir: &Path, depth: usize, out: &mut HashMap<String, FileFingerprint>) {
    if depth > MAX_WATCH_DEPTH || out.len() >= MAX_WATCHED_FILES {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_WATCHED_FILES {
            break;
        }
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if file_type.is_dir() {
            if IGNORED_DIRS.iter().any(|ignored| *ignored == name_str) {
                continue;
            }
            walk_tree(root, &entry.path(), depth + 1, out);
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        let path = entry.path();
        let Some(normalized) = normalize_watched_path(root, &path) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        out.insert(normalized, (meta.len(), modified_ns));
    }
}

fn diff_snapshots(
    before: &HashMap<String, FileFingerprint>,
    after: &HashMap<String, FileFingerprint>,
) -> Vec<String> {
    let mut changed = Vec::new();
    for (path, fp) in after {
        if before.get(path) != Some(fp) {
            changed.push(path.clone());
        }
    }
    for path in before.keys() {
        if !after.contains_key(path) {
            changed.push(path.clone());
        }
    }
    changed.sort();
    changed
}

/// Runs a read-only `git` command with a strict timeout so huge repos never block AI calls.
fn run_git_with_timeout(root: &Path, args: &[&str], timeout: Duration) -> Option<String> {
    let mut child = Command::new("git")
        .current_dir(root)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout
            .by_ref()
            .take((MAX_DIFF_CHARS * 4) as u64)
            .read_to_end(&mut buf);
        buf
    });

    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let bytes = reader.join().ok()?;
                return status
                    .success()
                    .then(|| String::from_utf8_lossy(&bytes).into_owned());
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return None;
            }
        }
    }
}

/// Reads staged, unstaged, and untracked working-tree changes via `git`
/// (strictly read-only, bounded by `GIT_TIMEOUT`, and gracefully empty for non-git folders).
pub fn read_uncommitted_changes(project_root: &str) -> UncommittedChanges {
    let root = Path::new(project_root);
    let Some(status_text) = run_git_with_timeout(
        root,
        &["--no-pager", "status", "--porcelain=v1", "-uall"],
        GIT_TIMEOUT,
    ) else {
        return UncommittedChanges::default();
    };

    let mut status_lines = Vec::new();
    let mut changed_files = Vec::new();

    for line in status_text.lines() {
        if line.len() < 4 {
            continue;
        }
        let code = line[..2].trim();
        let raw_path = line[3..].trim();
        let path = raw_path
            .rsplit_once(" -> ")
            .map(|(_, dst)| dst)
            .unwrap_or(raw_path)
            .trim_matches('"')
            .replace('\\', "/");
        if path.is_empty() || is_noisy_diff_path(&path) {
            continue;
        }
        if status_lines.len() < MAX_STATUS_FILES {
            status_lines.push(format!("{code} {path}"));
            changed_files.push(path);
        }
    }

    if status_lines.is_empty() {
        return UncommittedChanges::default();
    }

    let diff_text = run_git_with_timeout(
        root,
        &[
            "--no-pager",
            "diff",
            "HEAD",
            "--unified=2",
            "--no-color",
            "--",
            ".",
            ":!pnpm-lock.yaml",
            ":!package-lock.json",
            ":!yarn.lock",
            ":!Cargo.lock",
        ],
        GIT_TIMEOUT,
    )
    .or_else(|| {
        run_git_with_timeout(
            root,
            &["--no-pager", "diff", "--unified=2", "--no-color"],
            GIT_TIMEOUT,
        )
    });

    let mut diff_excerpt = String::new();
    let mut diff_truncated = false;
    if let Some(raw) = diff_text {
        for (count, ch) in raw.chars().enumerate() {
            if count >= MAX_DIFF_CHARS {
                diff_truncated = true;
                break;
            }
            diff_excerpt.push(ch);
        }
    }

    UncommittedChanges {
        changed_files,
        status_lines,
        diff_excerpt,
        diff_truncated,
    }
}

fn is_noisy_diff_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".lock")
        || lower.ends_with("pnpm-lock.yaml")
        || lower.ends_with("package-lock.json")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp")
        || lower.ends_with(".ico")
        || lower.ends_with(".icns")
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::Path;

    use super::{diff_snapshots, is_noisy_diff_path, normalize_watched_path};

    #[test]
    fn detects_added_modified_and_removed_files() {
        let mut before = HashMap::new();
        before.insert("src/a.ts".to_owned(), (100, 1));
        before.insert("src/removed.ts".to_owned(), (50, 1));

        let mut after = HashMap::new();
        after.insert("src/a.ts".to_owned(), (120, 2));
        after.insert("src/added.ts".to_owned(), (80, 3));

        assert_eq!(
            diff_snapshots(&before, &after),
            vec!["src/a.ts", "src/added.ts", "src/removed.ts"]
        );
    }

    #[test]
    fn filters_lockfiles_and_binary_assets_from_diff_summary() {
        assert!(is_noisy_diff_path("pnpm-lock.yaml"));
        assert!(is_noisy_diff_path("src-tauri/Cargo.lock"));
        assert!(is_noisy_diff_path("assets/logo.webp"));
        assert!(!is_noisy_diff_path("src/App.tsx"));
    }

    #[test]
    fn normalizes_and_filters_watched_source_paths() {
        let root = Path::new("/repo");
        assert_eq!(
            normalize_watched_path(root, Path::new("/repo/src/App.tsx")).as_deref(),
            Some("src/App.tsx")
        );
        assert_eq!(
            normalize_watched_path(root, Path::new("/repo/node_modules/pkg/index.js")),
            None
        );
        assert_eq!(
            normalize_watched_path(root, Path::new("/repo/README.md")),
            None
        );
    }
}
