//! Safe relative-path validation and symlink-aware file reading.
//!
//! Ensures every source read requested by the UI or AI read-only tools stays
//! strictly within a registered project's canonical root directory.

use std::{
    fs::File,
    io::Read,
    path::{Component, Path},
};

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub(crate) enum ProjectReadError {
    InvalidPath,
    Unavailable,
    TooLarge,
    InvalidUtf8,
}

pub(crate) fn safe_relative_path(relative_path: &str) -> Result<&Path, ProjectReadError> {
    let path = Path::new(relative_path);
    if relative_path.is_empty()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(ProjectReadError::InvalidPath);
    }
    Ok(path)
}

pub(crate) fn read_project_file_limited(
    root: &str,
    relative_path: &str,
    max_bytes: u64,
    require_utf8: bool,
) -> Result<(String, bool), ProjectReadError> {
    let relative = safe_relative_path(relative_path)?;
    let canonical_root = Path::new(root)
        .canonicalize()
        .map_err(|_| ProjectReadError::Unavailable)?;
    let canonical_file = canonical_root
        .join(relative)
        .canonicalize()
        .map_err(|_| ProjectReadError::Unavailable)?;
    if !canonical_file.starts_with(&canonical_root) {
        return Err(ProjectReadError::Unavailable);
    }

    let file = File::open(canonical_file).map_err(|_| ProjectReadError::Unavailable)?;
    let metadata = file.metadata().map_err(|_| ProjectReadError::Unavailable)?;
    if !metadata.is_file() {
        return Err(ProjectReadError::Unavailable);
    }
    if require_utf8 && metadata.len() > max_bytes {
        return Err(ProjectReadError::TooLarge);
    }

    let cap = usize::try_from(metadata.len().min(max_bytes)).unwrap_or(0);
    let mut bytes = Vec::with_capacity(cap);
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|_| ProjectReadError::Unavailable)?;
    let truncated = bytes.len() as u64 > max_bytes;
    if require_utf8 {
        if truncated {
            return Err(ProjectReadError::TooLarge);
        }
        let text = String::from_utf8(bytes).map_err(|_| ProjectReadError::InvalidUtf8)?;
        return Ok((text, false));
    }

    bytes.truncate(usize::try_from(max_bytes).unwrap_or(usize::MAX));
    Ok((String::from_utf8_lossy(&bytes).into_owned(), truncated))
}

#[cfg(test)]
mod tests {
    use super::{safe_relative_path, ProjectReadError};

    #[test]
    fn accepts_only_nonempty_relative_paths_without_parent_components() {
        assert!(safe_relative_path("src/lib.ts").is_ok());
        assert_eq!(safe_relative_path(""), Err(ProjectReadError::InvalidPath));
        assert_eq!(
            safe_relative_path("../outside.ts"),
            Err(ProjectReadError::InvalidPath)
        );
        assert_eq!(
            safe_relative_path("src/../../outside.ts"),
            Err(ProjectReadError::InvalidPath)
        );
        assert_eq!(
            safe_relative_path("/etc/passwd"),
            Err(ProjectReadError::InvalidPath)
        );
    }
}
