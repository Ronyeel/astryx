//! Hardened, pure-Rust GitHub repository listing and tarball import backend.
//!
//! Security & portability invariants:
//! - Zero external `git` binary dependency — downloads snapshots directly from
//!   GitHub's HTTPS tarball API (`api.github.com/repos/{owner}/{repo}/tarball`),
//!   using the exact same `Authorization: Bearer <token>` flow that lists private
//!   repositories and working identically on desktop and mobile targets.
//! - Only `https://github.com/<owner>/<repo>` targets are accepted (no `http://`,
//!   `file://`, `ssh://`, embedded credentials, or custom hosts).
//! - Tarball extraction rejects symlinks, hardlinks, device nodes, absolute paths,
//!   and `..` traversal components, and enforces strict archive size & file-count
//!   limits against decompression bombs.
//! - OAuth tokens stay strictly in memory and are never written to disk or logs.

use std::{
    fs::{self, File},
    io::{Cursor, Read, Write},
    path::{Component, Path, PathBuf},
};

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::{project_store, AppState};

const GITHUB_API_REPOS_URL: &str =
    "https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member";
const MAX_TOKEN_LEN: usize = 512;
const MAX_SEGMENT_LEN: usize = 100;
const MAX_TARBALL_BYTES: usize = 128 * 1024 * 1024;
const MAX_EXTRACTED_BYTES: u64 = 256 * 1024 * 1024;
const MAX_EXTRACTED_FILES: usize = 25_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitHubRepo {
    pub full_name: String,
    pub owner: String,
    pub name: String,
    pub description: Option<String>,
    pub private: bool,
    pub language: Option<String>,
    pub default_branch: String,
    pub updated_at: String,
    pub html_url: String,
}

#[derive(Debug, Deserialize)]
struct ApiRepoResponse {
    full_name: String,
    name: String,
    owner: ApiRepoOwner,
    description: Option<String>,
    private: bool,
    language: Option<String>,
    default_branch: Option<String>,
    updated_at: Option<String>,
    html_url: String,
}

#[derive(Debug, Deserialize)]
struct ApiRepoOwner {
    login: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportGitHubRepoRequest {
    pub repo_url: String,
    pub access_token: Option<String>,
}

#[tauri::command]
pub async fn github_list_repos(
    state: State<'_, AppState>,
    access_token: String,
) -> Result<Vec<GitHubRepo>, String> {
    let token = validate_github_token(&access_token)?;

    let response = state
        .http_client
        .get(GITHUB_API_REPOS_URL)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "ASTRYX-Desktop")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|_| "Could not reach GitHub. Check your internet connection.".to_owned())?;

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("GitHub authorization expired. Reconnect your GitHub account.".to_owned());
    }
    if !response.status().is_success() {
        return Err(format!(
            "GitHub returned HTTP {} while listing repositories.",
            response.status().as_u16()
        ));
    }

    let items: Vec<ApiRepoResponse> = response
        .json()
        .await
        .map_err(|_| "GitHub returned an unexpected repository list.".to_owned())?;

    Ok(items
        .into_iter()
        .filter(|item| {
            validate_github_segment(&item.owner.login).is_ok()
                && validate_github_segment(&item.name).is_ok()
        })
        .map(|item| GitHubRepo {
            full_name: item.full_name,
            owner: item.owner.login,
            name: item.name,
            description: item.description,
            private: item.private,
            language: item.language,
            default_branch: item.default_branch.unwrap_or_else(|| "main".to_owned()),
            updated_at: item.updated_at.unwrap_or_default(),
            html_url: item.html_url,
        })
        .collect())
}

#[tauri::command]
pub async fn import_github_repo(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ImportGitHubRepoRequest,
) -> Result<project_store::Project, String> {
    let (owner, repo) = parse_github_repo_url(&request.repo_url)?;
    let token = request
        .access_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(validate_github_token)
        .transpose()?
        .map(str::to_owned);

    let tarball_url = format!("https://api.github.com/repos/{owner}/{repo}/tarball");
    let mut http_req = state
        .http_client
        .get(&tarball_url)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "ASTRYX-Desktop");
    if let Some(tok) = token.as_deref() {
        http_req = http_req.bearer_auth(tok);
    }

    let mut response = http_req
        .send()
        .await
        .map_err(|_| "Could not download repository from GitHub.".to_owned())?;

    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("GitHub authorization expired. Reconnect your GitHub account.".to_owned());
    }
    if response.status() == reqwest::StatusCode::FORBIDDEN
        || response.status() == reqwest::StatusCode::NOT_FOUND
    {
        return Err(
            "Repository not found or requires GitHub sign-in with private repo access.".to_owned(),
        );
    }
    if !response.status().is_success() {
        return Err(format!(
            "GitHub returned HTTP {} while downloading the repository.",
            response.status().as_u16()
        ));
    }

    if let Some(len) = response.content_length() {
        if len as usize > MAX_TARBALL_BYTES {
            return Err("Repository archive exceeds the 128 MB import limit.".to_owned());
        }
    }

    let mut archive_bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Connection interrupted while downloading repository.".to_owned())?
    {
        if archive_bytes.len().saturating_add(chunk.len()) > MAX_TARBALL_BYTES {
            return Err("Repository archive exceeds the 128 MB import limit.".to_owned());
        }
        archive_bytes.extend_from_slice(&chunk);
    }

    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Could not locate local application storage.".to_owned())?;
    let repos_root = data_dir.join("github");
    let final_dir = repos_root.join(&owner).join(&repo);

    let owner_clone = owner.clone();
    let repo_clone = repo.clone();
    tauri::async_runtime::spawn_blocking(move || {
        extract_tarball_safely(&repos_root, &owner_clone, &repo_clone, archive_bytes)
    })
    .await
    .map_err(|_| "Repository extraction failed unexpectedly.".to_owned())??;

    let path_str = final_dir
        .to_str()
        .ok_or_else(|| "Imported repository path is not valid UTF-8.".to_owned())?;
    project_store::add_or_reopen(&state.database, path_str.to_owned())
        .await
        .map_err(|error| error.message.to_owned())
}

fn extract_tarball_safely(
    repos_root: &Path,
    owner: &str,
    repo: &str,
    archive_bytes: Vec<u8>,
) -> Result<(), String> {
    fs::create_dir_all(repos_root)
        .map_err(|_| "Could not prepare local GitHub cache directory.".to_owned())?;
    let canonical_root = repos_root
        .canonicalize()
        .map_err(|_| "Could not validate local GitHub cache directory.".to_owned())?;

    let owner_dir = canonical_root.join(owner);
    fs::create_dir_all(&owner_dir)
        .map_err(|_| "Could not prepare repository folder.".to_owned())?;
    let canonical_owner = owner_dir
        .canonicalize()
        .map_err(|_| "Could not validate repository folder.".to_owned())?;
    if !canonical_owner.starts_with(&canonical_root) {
        return Err("Invalid repository destination path.".to_owned());
    }

    let staging_dir = canonical_owner.join(format!(".{repo}.staging"));
    let target_dir = canonical_owner.join(repo);
    if staging_dir.exists() {
        let _ = fs::remove_dir_all(&staging_dir);
    }
    fs::create_dir_all(&staging_dir)
        .map_err(|_| "Could not create repository staging directory.".to_owned())?;

    let decoder = GzDecoder::new(Cursor::new(archive_bytes));
    let extract_result = extract_tar_stream(decoder, &staging_dir);
    if let Err(error) = extract_result {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(error);
    }

    if target_dir.exists() {
        fs::remove_dir_all(&target_dir)
            .map_err(|_| "Could not replace previous repository snapshot.".to_owned())?;
    }
    fs::rename(&staging_dir, &target_dir)
        .map_err(|_| "Could not finalize imported repository.".to_owned())?;

    Ok(())
}

/// Hardened POSIX/USTAR/PAX tar reader: extracts only regular files, strips the
/// top-level GitHub archive prefix, rejects path traversal & symlinks, and caps
/// total extracted bytes and file count.
fn extract_tar_stream<R: Read>(mut reader: R, dest_root: &Path) -> Result<(), String> {
    let mut header = [0u8; 512];
    let mut total_bytes = 0u64;
    let mut total_files = 0usize;
    let mut pending_long_path: Option<String> = None;

    loop {
        if !read_exact_or_eof(&mut reader, &mut header)? {
            break;
        }
        if header.iter().all(|&b| b == 0) {
            break;
        }

        let size = parse_tar_size(&header[124..136])
            .ok_or_else(|| "Corrupt repository archive header.".to_owned())?;
        let typeflag = header[156];
        let padded_skip = (512 - (size % 512)) % 512;

        // Handle GNU LongName ('L') and PAX extended header ('x') for paths > 100 chars.
        if typeflag == b'L' {
            let mut name_buf = vec![0u8; usize::try_from(size.min(8192)).unwrap_or(0)];
            reader
                .read_exact(&mut name_buf)
                .map_err(|_| "Failed reading archive entry name.".to_owned())?;
            if size > name_buf.len() as u64 {
                discard_exact(&mut reader, size - name_buf.len() as u64)?;
            }
            discard_exact(&mut reader, padded_skip)?;
            let name = String::from_utf8_lossy(&name_buf)
                .trim_end_matches('\0')
                .to_owned();
            pending_long_path = Some(name);
            continue;
        }

        if typeflag == b'x' {
            let mut pax_buf = vec![0u8; usize::try_from(size.min(16_384)).unwrap_or(0)];
            reader
                .read_exact(&mut pax_buf)
                .map_err(|_| "Failed reading archive metadata.".to_owned())?;
            if size > pax_buf.len() as u64 {
                discard_exact(&mut reader, size - pax_buf.len() as u64)?;
            }
            discard_exact(&mut reader, padded_skip)?;
            if let Some(path) = parse_pax_path(&String::from_utf8_lossy(&pax_buf)) {
                pending_long_path = Some(path);
            }
            continue;
        }

        let raw_path = pending_long_path.take().unwrap_or_else(|| {
            let name = read_cstr(&header[0..100]);
            let prefix = read_cstr(&header[345..500]);
            if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            }
        });

        // Only extract regular files ('0' or '\0'); skip directories, symlinks, hardlinks, etc.
        let is_regular_file = typeflag == b'0' || typeflag == 0;
        let safe_rel = if is_regular_file {
            strip_top_component_safely(&raw_path)
        } else {
            None
        };

        let Some(rel_path) = safe_rel else {
            discard_exact(&mut reader, size + padded_skip)?;
            continue;
        };

        total_files += 1;
        if total_files > MAX_EXTRACTED_FILES {
            return Err("Repository exceeds the 25,000 file import limit.".to_owned());
        }
        total_bytes = total_bytes.saturating_add(size);
        if total_bytes > MAX_EXTRACTED_BYTES {
            return Err("Repository exceeds the 256 MB extracted size limit.".to_owned());
        }

        let target = dest_root.join(&rel_path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|_| "Could not create extracted directory.".to_owned())?;
        }
        let mut out =
            File::create(&target).map_err(|_| "Could not write extracted file.".to_owned())?;
        copy_exact(&mut reader, &mut out, size)?;
        discard_exact(&mut reader, padded_skip)?;
    }

    Ok(())
}

fn read_cstr(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).into_owned()
}

fn parse_tar_size(field: &[u8]) -> Option<u64> {
    if field.first() == Some(&0x80) {
        // GNU base-256 binary size encoding
        let mut value = 0u64;
        for &b in &field[1..] {
            value = value.checked_shl(8)?.checked_add(u64::from(b))?;
        }
        return Some(value);
    }
    let text = std::str::from_utf8(field)
        .ok()?
        .trim_matches(|c: char| c == '\0' || c.is_ascii_whitespace());
    if text.is_empty() {
        return Some(0);
    }
    u64::from_str_radix(text, 8).ok()
}

fn parse_pax_path(pax: &str) -> Option<String> {
    for line in pax.lines() {
        if let Some((_, rest)) = line.split_once(' ') {
            if let Some(path) = rest.strip_prefix("path=") {
                return Some(path.to_owned());
            }
        }
    }
    None
}

fn strip_top_component_safely(raw: &str) -> Option<PathBuf> {
    let mut parts = Vec::new();
    let mut skipped_root = false;
    for component in Path::new(raw).components() {
        match component {
            Component::Normal(seg) => {
                if !skipped_root {
                    skipped_root = true;
                    continue;
                }
                parts.push(seg);
            }
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if parts.is_empty() {
        return None;
    }
    let mut rel = PathBuf::new();
    for seg in parts {
        rel.push(seg);
    }
    Some(rel)
}

fn read_exact_or_eof<R: Read>(reader: &mut R, buf: &mut [u8]) -> Result<bool, String> {
    let mut offset = 0;
    while offset < buf.len() {
        match reader.read(&mut buf[offset..]) {
            Ok(0) => {
                if offset == 0 {
                    return Ok(false);
                }
                return Err("Unexpected end of repository archive.".to_owned());
            }
            Ok(n) => offset += n,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err("Failed reading repository archive.".to_owned()),
        }
    }
    Ok(true)
}

fn copy_exact<R: Read, W: Write>(
    reader: &mut R,
    writer: &mut W,
    mut remaining: u64,
) -> Result<(), String> {
    let mut buf = [0u8; 8192];
    while remaining > 0 {
        let to_read = usize::try_from(remaining.min(buf.len() as u64)).unwrap_or(buf.len());
        reader
            .read_exact(&mut buf[..to_read])
            .map_err(|_| "Unexpected end of repository archive.".to_owned())?;
        writer
            .write_all(&buf[..to_read])
            .map_err(|_| "Failed writing extracted file.".to_owned())?;
        remaining -= to_read as u64;
    }
    Ok(())
}

fn discard_exact<R: Read>(reader: &mut R, mut remaining: u64) -> Result<(), String> {
    let mut buf = [0u8; 8192];
    while remaining > 0 {
        let to_read = usize::try_from(remaining.min(buf.len() as u64)).unwrap_or(buf.len());
        reader
            .read_exact(&mut buf[..to_read])
            .map_err(|_| "Unexpected end of repository archive.".to_owned())?;
        remaining -= to_read as u64;
    }
    Ok(())
}

pub(crate) fn validate_github_token(token: &str) -> Result<&str, String> {
    let trimmed = token.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_TOKEN_LEN {
        return Err("Invalid GitHub access token.".to_owned());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_graphic() && b != b'\r' && b != b'\n')
    {
        return Err("Invalid GitHub access token.".to_owned());
    }
    Ok(trimmed)
}

pub(crate) fn validate_github_segment(segment: &str) -> Result<&str, String> {
    if segment.is_empty()
        || segment.len() > MAX_SEGMENT_LEN
        || segment == "."
        || segment == ".."
        || segment.starts_with('-')
        || !segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err(
            "Enter a valid GitHub repository URL (https://github.com/owner/repo).".to_owned(),
        );
    }
    Ok(segment)
}

pub(crate) fn parse_github_repo_url(raw: &str) -> Result<(String, String), String> {
    let trimmed = raw.trim();
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| {
        "Enter a valid GitHub repository URL (https://github.com/owner/repo).".to_owned()
    })?;

    if parsed.scheme() != "https"
        || parsed.host_str() != Some("github.com")
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.port().is_some()
    {
        return Err("Only https://github.com/owner/repo URLs are supported.".to_owned());
    }

    let segments: Vec<&str> = parsed
        .path_segments()
        .map(|iter| iter.filter(|part| !part.is_empty()).collect())
        .unwrap_or_default();
    if segments.len() != 2 {
        return Err("Enter a repository URL in the form https://github.com/owner/repo.".to_owned());
    }

    let owner = validate_github_segment(segments[0])?;
    let repo_raw = segments[1].strip_suffix(".git").unwrap_or(segments[1]);
    let repo = validate_github_segment(repo_raw)?;
    Ok((owner.to_owned(), repo.to_owned()))
}

#[cfg(test)]
mod tests {
    use super::{parse_github_repo_url, strip_top_component_safely, validate_github_token};

    #[test]
    fn parses_valid_https_github_urls() {
        assert_eq!(
            parse_github_repo_url("https://github.com/Ronyeel/astryx").unwrap(),
            ("Ronyeel".to_owned(), "astryx".to_owned())
        );
        assert_eq!(
            parse_github_repo_url("https://github.com/Ronyeel/astryx.git").unwrap(),
            ("Ronyeel".to_owned(), "astryx".to_owned())
        );
        assert_eq!(
            parse_github_repo_url("https://github.com/org-name/repo_1.2/").unwrap(),
            ("org-name".to_owned(), "repo_1.2".to_owned())
        );
    }

    #[test]
    fn rejects_unsafe_or_non_github_urls() {
        assert!(parse_github_repo_url("http://github.com/owner/repo").is_err());
        assert!(parse_github_repo_url("file:///etc/passwd").is_err());
        assert!(parse_github_repo_url("https://evil.com/owner/repo").is_err());
        assert!(parse_github_repo_url("https://user:pass@github.com/owner/repo").is_err());
        assert!(parse_github_repo_url("https://github.com/../etc").is_err());
        assert!(parse_github_repo_url("https://github.com/-owner/repo").is_err());
        assert!(parse_github_repo_url("https://github.com/owner/-repo").is_err());
        assert!(parse_github_repo_url("https://github.com/owner/repo/tree/main").is_err());
    }

    #[test]
    fn rejects_traversal_in_archive_paths() {
        assert_eq!(
            strip_top_component_safely("Ronyeel-astryx-abc123/src/App.tsx")
                .unwrap()
                .to_str()
                .unwrap(),
            "src/App.tsx"
        );
        assert!(strip_top_component_safely("Ronyeel-astryx-abc123/../../etc/passwd").is_none());
        assert!(strip_top_component_safely("/etc/passwd").is_none());
        assert!(strip_top_component_safely("Ronyeel-astryx-abc123/").is_none());
    }

    #[test]
    fn validates_tokens() {
        assert!(validate_github_token("gho_validToken123").is_ok());
        assert!(validate_github_token("bad\ntoken").is_err());
        assert!(validate_github_token("").is_err());
    }
}
