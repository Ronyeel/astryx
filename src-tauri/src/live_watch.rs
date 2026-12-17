//! Real-time project file watcher and read-only pre-commit (`git`) change reader.
//!
//! Watches the active project's working tree with a lightweight, zero-dependency
//! metadata poller (skipping build/vendor directories) and emits debounced
//! `project://files-changed` events so the Code Inspector, Map, and AI stay in
//! sync as the user edits in VS Code or another editor.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, UNIX_EPOCH},
};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::{project_store, AppState};

const POLL_INTERVAL: Duration = Duration::from_millis(1_500);
const DEBOUNCE_DELAY: Duration = Duration::from_millis(450);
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
            let mut baseline = snapshot_source_tree(&root);
            while generation.load(Ordering::SeqCst) == next_gen {
                std::thread::sleep(POLL_INTERVAL);
                if generation.load(Ordering::SeqCst) != next_gen {
                    break;
                }
                let current = snapshot_source_tree(&root);
                let mut changed = diff_snapshots(&baseline, &current);
                if changed.is_empty() {
                    continue;
                }

                // Short debounce to coalesce multi-file saves / formatter writes.
                std::thread::sleep(DEBOUNCE_DELAY);
                if generation.load(Ordering::SeqCst) != next_gen {
                    break;
                }
                let settled = snapshot_source_tree(&root);
                let settled_changed = diff_snapshots(&baseline, &settled);
                if !settled_changed.is_empty() {
                    changed = settled_changed;
                }
                baseline = settled;

                changed.truncate(50);
                let _ = app.emit(
                    "project://files-changed",
                    ProjectFilesChangedEvent {
                        project_id: project_id.clone(),
                        changed_paths: changed,
                    },
                );
            }
        })
        .map_err(|_| "Could not start live file watcher.".to_owned())?;

    Ok(())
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
        let ext_ok = path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| {
                SUPPORTED_EXTENSIONS
                    .iter()
                    .any(|allowed| allowed.eq_ignore_ascii_case(ext))
            });
        if !ext_ok {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        if let Ok(rel) = path.strip_prefix(root) {
            let normalized = rel.to_string_lossy().replace('\\', "/");
            out.insert(normalized, (meta.len(), modified_ns));
        }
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

/// Reads staged, unstaged, and untracked working-tree changes via `git`
/// (strictly read-only, bounded, and gracefully returns empty for non-git folders).
pub fn read_uncommitted_changes(project_root: &str) -> UncommittedChanges {
    let root = Path::new(project_root);
    let status_out = match Command::new("git")
        .current_dir(root)
        .args(["--no-pager", "status", "--porcelain=v1", "-uall"])
        .output()
    {
        Ok(out) if out.status.success() => out,
        _ => return UncommittedChanges::default(),
    };

    let status_text = String::from_utf8_lossy(&status_out.stdout);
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

    // Prefer diff against HEAD (includes both staged and unstaged changes);
    // fall back to `git diff` for brand-new repos with no commits yet.
    let diff_out = Command::new("git")
        .current_dir(root)
        .args([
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
        ])
        .output()
        .ok()
        .filter(|out| out.status.success())
        .or_else(|| {
            Command::new("git")
                .current_dir(root)
                .args(["--no-pager", "diff", "--unified=2", "--no-color"])
                .output()
                .ok()
                .filter(|out| out.status.success())
        });

    let mut diff_excerpt = String::new();
    let mut diff_truncated = false;
    if let Some(out) = diff_out {
        let raw = String::from_utf8_lossy(&out.stdout);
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

    use super::{diff_snapshots, is_noisy_diff_path};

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
}
