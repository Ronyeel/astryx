//! Hardened GitHub repository listing and shallow-clone import backend.
//!
//! Security invariants:
//! - Only `https://github.com/<owner>/<repo>` targets are accepted (no `file://`,
//!   `ssh://`, `ext::`, embedded credentials, or custom hosts).
//! - `owner` and `repo` segments reject path traversal, whitespace, and leading
//!   `-` characters to prevent argument injection.
//! - `git` is invoked directly without a shell, with `core.hooksPath=/dev/null`,
//!   `core.symlinks=false`, `protocol.file.allow=never`, and `GIT_ALLOW_PROTOCOL=https`.
//! - OAuth tokens are passed solely via transient per-invocation HTTP headers,
//!   never persisted into `.git/config`, and scrubbed from any error output.

use std::{
    path::{Path, PathBuf},
    process::Command,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::{project_store, AppState};

const GITHUB_API_REPOS_URL: &str =
    "https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member";
const MAX_TOKEN_LEN: usize = 512;
const MAX_SEGMENT_LEN: usize = 100;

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

    let data_dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Could not locate local application storage.".to_owned())?;
    let repos_root = data_dir.join("github");
    let clone_dir = repos_root.join(&owner).join(&repo);

    let owner_clone = owner.clone();
    let repo_clone = repo.clone();

    tauri::async_runtime::spawn_blocking(move || {
        sync_github_repo(&repos_root, &owner_clone, &repo_clone, token.as_deref())
    })
    .await
    .map_err(|_| "GitHub import task failed unexpectedly.".to_owned())??;

    let path_str = clone_dir
        .to_str()
        .ok_or_else(|| "Cloned repository path is not valid UTF-8.".to_owned())?;
    project_store::add(&state.database, path_str.to_owned())
        .await
        .map_err(|error| error.message.to_owned())
}

fn sync_github_repo(
    repos_root: &Path,
    owner: &str,
    repo: &str,
    access_token: Option<&str>,
) -> Result<(), String> {
    std::fs::create_dir_all(repos_root)
        .map_err(|_| "Could not prepare local GitHub cache directory.".to_owned())?;
    let canonical_root = repos_root
        .canonicalize()
        .map_err(|_| "Could not validate local GitHub cache directory.".to_owned())?;

    let owner_dir = canonical_root.join(owner);
    std::fs::create_dir_all(&owner_dir)
        .map_err(|_| "Could not prepare repository folder.".to_owned())?;
    let canonical_owner = owner_dir
        .canonicalize()
        .map_err(|_| "Could not validate repository folder.".to_owned())?;
    if !canonical_owner.starts_with(&canonical_root) {
        return Err("Invalid repository destination path.".to_owned());
    }

    let safe_target: PathBuf = canonical_owner.join(repo);
    let remote_url = format!("https://github.com/{owner}/{repo}.git");

    if safe_target.join(".git").is_dir() {
        run_hardened_git(
            Some(&safe_target),
            access_token,
            &["fetch", "--depth", "1", "origin"],
        )?;
        run_hardened_git(Some(&safe_target), None, &["reset", "--hard", "FETCH_HEAD"])?;
    } else {
        if safe_target.exists() {
            let _ = std::fs::remove_dir_all(&safe_target);
        }
        let target_str = safe_target
            .to_str()
            .ok_or_else(|| "Repository destination path is not valid UTF-8.".to_owned())?;
        run_hardened_git(
            None,
            access_token,
            &["clone", "--depth", "1", "--", &remote_url, target_str],
        )?;
    }

    // Verify the final cloned directory stays inside our sandboxed cache root.
    let canonical_target = safe_target
        .canonicalize()
        .map_err(|_| "Cloned repository could not be verified.".to_owned())?;
    if !canonical_target.starts_with(&canonical_root) {
        let _ = std::fs::remove_dir_all(&safe_target);
        return Err("Cloned repository escaped the allowed cache directory.".to_owned());
    }
    Ok(())
}

fn run_hardened_git(
    cwd: Option<&Path>,
    access_token: Option<&str>,
    args: &[&str],
) -> Result<(), String> {
    let mut cmd = Command::new("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ALLOW_PROTOCOL", "https")
        .args([
            "-c",
            "core.symlinks=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "protocol.file.allow=never",
            "-c",
            "protocol.ext.allow=never",
            "-c",
            "credential.helper=",
        ]);

    let basic_header = access_token.map(|token| {
        let encoded = encode_base64(format!("x-access-token:{token}").as_bytes());
        (
            encoded.clone(),
            format!("http.https://github.com/.extraheader=Authorization: Basic {encoded}"),
        )
    });
    if let Some((_, header_arg)) = &basic_header {
        cmd.arg("-c").arg(header_arg);
    }

    cmd.args(args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }

    let output = cmd.output().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            "Git is not installed on this machine. Install Git to import GitHub repositories."
                .to_owned()
        } else {
            "Could not launch Git to import the repository.".to_owned()
        }
    })?;

    if output.status.success() {
        return Ok(());
    }

    let raw_stderr = String::from_utf8_lossy(&output.stderr);
    let mut sanitized = scrub_token(&raw_stderr, access_token);
    if let Some((encoded, _)) = &basic_header {
        sanitized = scrub_token(&sanitized, Some(encoded.as_str()));
    }
    if sanitized.contains("Authentication failed")
        || sanitized.contains("could not read Username")
        || sanitized.contains("Repository not found")
    {
        return Err(
            "Repository not found or requires GitHub sign-in with private repo access.".to_owned(),
        );
    }
    let summary = sanitized
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("Git import failed.");
    Err(format!("GitHub import failed: {}", summary.trim()))
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn scrub_token(text: &str, access_token: Option<&str>) -> String {
    match access_token {
        Some(token) if !token.is_empty() => text.replace(token, "[REDACTED]"),
        _ => text.to_owned(),
    }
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
    use super::{parse_github_repo_url, scrub_token, validate_github_token};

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
    fn validates_and_scrubs_tokens() {
        assert!(validate_github_token("gho_validToken123").is_ok());
        assert!(validate_github_token("bad\ntoken").is_err());
        assert!(validate_github_token("").is_err());
        assert_eq!(
            scrub_token("fatal: header Bearer gho_secret failed", Some("gho_secret")),
            "fatal: header Bearer [REDACTED] failed"
        );
        assert_eq!(
            super::encode_base64(b"x-access-token:abc"),
            "eC1hY2Nlc3MtdG9rZW46YWJj"
        );
    }
}
