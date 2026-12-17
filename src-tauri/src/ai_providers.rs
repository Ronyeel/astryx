//! Local-only BYOK (Bring Your Own Key) AI provider store for ASTRYX.
//!
//! Stores user-configured Gemini, OpenAI (ChatGPT), Anthropic (Claude),
//! OpenRouter, and OpenAI-compatible custom providers in a user-private
//! JSON file (`0o600` on Unix) inside the app local data directory.
//! Raw API keys are never returned across IPC to the frontend.

use std::{
    fs,
    net::IpAddr,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::{gemini::byok, AppState};

const PROVIDERS_FILENAME: &str = "ai_providers.json";
const MAX_PROVIDERS: usize = 20;
const MAX_LABEL_CHARS: usize = 64;
const MAX_MODEL_CHARS: usize = 120;
const MAX_KEY_CHARS: usize = 512;

static STORE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiProviderKind {
    Gemini,
    Openai,
    Anthropic,
    Openrouter,
    Custom,
}

impl AiProviderKind {
    pub fn default_label(self) -> &'static str {
        match self {
            Self::Gemini => "Google Gemini",
            Self::Openai => "OpenAI (ChatGPT)",
            Self::Anthropic => "Anthropic (Claude)",
            Self::Openrouter => "OpenRouter",
            Self::Custom => "Custom OpenAI-Compatible",
        }
    }

    pub fn default_model(self) -> &'static str {
        match self {
            Self::Gemini => "gemini-2.5-flash",
            Self::Openai => "gpt-4.1-mini",
            Self::Anthropic => "claude-3-7-sonnet-latest",
            Self::Openrouter => "openai/gpt-4.1-mini",
            Self::Custom => "llama3.2",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderRecord {
    pub id: String,
    pub label: String,
    pub kind: AiProviderKind,
    pub model: String,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_key: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProviders {
    active_provider_id: Option<String>,
    providers: Vec<AiProviderRecord>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderSummary {
    pub id: String,
    pub label: String,
    pub kind: AiProviderKind,
    pub model: String,
    pub base_url: Option<String>,
    pub has_api_key: bool,
    pub api_key_hint: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProvidersState {
    pub active_provider_id: Option<String>,
    pub providers: Vec<AiProviderSummary>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAiProviderInput {
    pub id: Option<String>,
    pub label: String,
    pub kind: AiProviderKind,
    pub model: String,
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    #[serde(default)]
    pub set_active: bool,
}

fn mask_api_key(key: &str) -> Option<String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return None;
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return Some("••••••••".to_owned());
    }
    let prefix: String = chars.iter().take(4).collect();
    let suffix: String = chars
        .iter()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    Some(format!("{prefix}…{suffix}"))
}

impl From<&AiProviderRecord> for AiProviderSummary {
    fn from(record: &AiProviderRecord) -> Self {
        Self {
            id: record.id.clone(),
            label: record.label.clone(),
            kind: record.kind,
            model: record.model.clone(),
            base_url: record.base_url.clone(),
            has_api_key: !record.api_key.trim().is_empty(),
            api_key_hint: mask_api_key(&record.api_key),
        }
    }
}

impl StoredProviders {
    fn to_state(&self) -> AiProvidersState {
        let active_provider_id = self
            .active_provider_id
            .as_ref()
            .filter(|id| self.providers.iter().any(|item| &item.id == *id))
            .cloned();
        AiProvidersState {
            active_provider_id,
            providers: self.providers.iter().map(AiProviderSummary::from).collect(),
        }
    }
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "Could not locate local application data directory.".to_owned())?;
    Ok(dir.join(PROVIDERS_FILENAME))
}

fn read_store_from_path(path: &Path) -> Result<StoredProviders, String> {
    if !path.exists() {
        return Ok(StoredProviders::default());
    }
    let raw = fs::read_to_string(path)
        .map_err(|_| "Could not read saved AI provider settings.".to_owned())?;
    serde_json::from_str::<StoredProviders>(&raw)
        .map_err(|_| "Saved AI provider settings could not be parsed.".to_owned())
}

fn write_store_to_path(path: &Path, store: &StoredProviders) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|_| "Could not create local configuration directory.".to_owned())?;
    }
    let payload = serde_json::to_string_pretty(store)
        .map_err(|_| "Could not serialize AI provider settings.".to_owned())?;
    let tmp_path = path.with_extension(format!("json.{}.tmp", Uuid::new_v4().simple()));

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;

        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|_| "Could not write AI provider settings.".to_owned())?;
        file.write_all(payload.as_bytes())
            .map_err(|_| "Could not write AI provider settings.".to_owned())?;
        file.sync_all()
            .map_err(|_| "Could not flush AI provider settings.".to_owned())?;
    }

    #[cfg(not(unix))]
    {
        fs::write(&tmp_path, payload.as_bytes())
            .map_err(|_| "Could not write AI provider settings.".to_owned())?;
    }

    fs::rename(&tmp_path, path).map_err(|_| {
        let _ = fs::remove_file(&tmp_path);
        "Could not save AI provider settings.".to_owned()
    })
}

pub fn validate_custom_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Enter a base URL for your custom OpenAI-compatible provider.".to_owned());
    }
    let url = reqwest::Url::parse(trimmed).map_err(|_| {
        "Enter a valid HTTP(S) base URL (e.g. https://api.groq.com/openai/v1).".to_owned()
    })?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Base URL must not embed credentials.".to_owned());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("Base URL must not contain query parameters or fragments.".to_owned());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "Base URL must include a valid host.".to_owned())?;
    let is_loopback = matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]");
    match url.scheme() {
        "https" => {}
        "http" if is_loopback => {}
        _ => {
            return Err(
                "Custom base URL must use https:// (or http://localhost / http://127.0.0.1 for local models)."
                    .to_owned(),
            );
        }
    }
    if let Ok(ip) = host.trim_matches(['[', ']']).parse::<IpAddr>() {
        let blocked = match ip {
            IpAddr::V4(v4) => v4.is_link_local() || v4.is_unspecified() || v4.is_broadcast(),
            IpAddr::V6(v6) => v6.is_unspecified(),
        };
        if blocked {
            return Err("That IP address is not allowed as an AI provider endpoint.".to_owned());
        }
    }
    Ok(trimmed.to_owned())
}

pub fn is_loopback_base_url(base_url: Option<&str>) -> bool {
    let Some(raw) = base_url else {
        return false;
    };
    reqwest::Url::parse(raw)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .is_some_and(|host| matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "[::1]"))
}

pub fn load_active_provider(app: &AppHandle) -> Result<Option<AiProviderRecord>, String> {
    let _guard = STORE_LOCK
        .lock()
        .map_err(|_| "AI provider store lock error.".to_owned())?;
    let path = store_path(app)?;
    let store = read_store_from_path(&path)?;
    let Some(active_id) = store.active_provider_id else {
        return Ok(None);
    };
    Ok(store
        .providers
        .into_iter()
        .find(|item| item.id == active_id))
}

#[tauri::command]
pub fn list_ai_providers(app: AppHandle) -> Result<AiProvidersState, String> {
    let _guard = STORE_LOCK
        .lock()
        .map_err(|_| "AI provider store lock error.".to_owned())?;
    let path = store_path(&app)?;
    Ok(read_store_from_path(&path)?.to_state())
}

#[tauri::command]
pub fn save_ai_provider(
    app: AppHandle,
    input: SaveAiProviderInput,
) -> Result<AiProvidersState, String> {
    let _guard = STORE_LOCK
        .lock()
        .map_err(|_| "AI provider store lock error.".to_owned())?;
    let path = store_path(&app)?;
    let mut store = read_store_from_path(&path)?;

    let label_trimmed = input.label.trim();
    let label = if label_trimmed.is_empty() {
        input.kind.default_label().to_owned()
    } else {
        label_trimmed.chars().take(MAX_LABEL_CHARS).collect()
    };

    let model_trimmed = input.model.trim();
    let model = if model_trimmed.is_empty() {
        input.kind.default_model().to_owned()
    } else if model_trimmed.chars().count() > MAX_MODEL_CHARS
        || model_trimmed.chars().any(char::is_whitespace)
    {
        return Err("Enter a valid model identifier without spaces.".to_owned());
    } else {
        model_trimmed.to_owned()
    };

    let base_url = match input.kind {
        AiProviderKind::Custom => Some(validate_custom_base_url(
            input.base_url.as_deref().unwrap_or_default(),
        )?),
        _ => None,
    };

    let existing_index = input
        .id
        .as_deref()
        .and_then(|id| store.providers.iter().position(|item| item.id == id));

    let incoming_key = input
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if let Some(key) = incoming_key {
        if key.chars().count() > MAX_KEY_CHARS {
            return Err("API key is too long.".to_owned());
        }
    }

    let final_key = if let Some(key) = incoming_key {
        key.to_owned()
    } else if let Some(idx) = existing_index {
        store.providers[idx].api_key.clone()
    } else {
        String::new()
    };

    let key_optional =
        input.kind == AiProviderKind::Custom && is_loopback_base_url(base_url.as_deref());
    if final_key.is_empty() && !key_optional {
        return Err("Enter an API key for this provider.".to_owned());
    }

    let provider_id = if let Some(idx) = existing_index {
        let id = store.providers[idx].id.clone();
        store.providers[idx] = AiProviderRecord {
            id: id.clone(),
            label,
            kind: input.kind,
            model,
            base_url,
            api_key: final_key,
        };
        id
    } else {
        if store.providers.len() >= MAX_PROVIDERS {
            return Err("You can save up to 20 AI provider profiles.".to_owned());
        }
        let id = Uuid::new_v4().to_string();
        store.providers.push(AiProviderRecord {
            id: id.clone(),
            label,
            kind: input.kind,
            model,
            base_url,
            api_key: final_key,
        });
        id
    };

    if input.set_active {
        store.active_provider_id = Some(provider_id);
    }

    write_store_to_path(&path, &store)?;
    Ok(store.to_state())
}

#[tauri::command]
pub fn delete_ai_provider(app: AppHandle, id: String) -> Result<AiProvidersState, String> {
    let _guard = STORE_LOCK
        .lock()
        .map_err(|_| "AI provider store lock error.".to_owned())?;
    let path = store_path(&app)?;
    let mut store = read_store_from_path(&path)?;
    store.providers.retain(|item| item.id != id);
    if store.active_provider_id.as_deref() == Some(id.as_str()) {
        store.active_provider_id = None;
    }
    write_store_to_path(&path, &store)?;
    Ok(store.to_state())
}

#[tauri::command]
pub fn set_active_ai_provider(
    app: AppHandle,
    id: Option<String>,
) -> Result<AiProvidersState, String> {
    let _guard = STORE_LOCK
        .lock()
        .map_err(|_| "AI provider store lock error.".to_owned())?;
    let path = store_path(&app)?;
    let mut store = read_store_from_path(&path)?;
    match id {
        None => store.active_provider_id = None,
        Some(target_id) => {
            if !store.providers.iter().any(|item| item.id == target_id) {
                return Err("The selected AI provider no longer exists.".to_owned());
            }
            store.active_provider_id = Some(target_id);
        }
    }
    write_store_to_path(&path, &store)?;
    Ok(store.to_state())
}

#[tauri::command]
pub async fn test_ai_provider(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<String, String> {
    let provider = {
        let _guard = STORE_LOCK
            .lock()
            .map_err(|_| "AI provider store lock error.".to_owned())?;
        let path = store_path(&app)?;
        let store = read_store_from_path(&path)?;
        store
            .providers
            .into_iter()
            .find(|item| item.id == id)
            .ok_or_else(|| "The selected AI provider was not found.".to_owned())?
    };

    byok::ping_provider(&state.http_client, &provider).await
}

#[cfg(test)]
mod tests {
    use super::{mask_api_key, validate_custom_base_url};

    #[test]
    fn masks_api_keys_safely() {
        assert_eq!(mask_api_key(""), None);
        assert_eq!(mask_api_key("short"), Some("••••••••".to_owned()));
        assert_eq!(
            mask_api_key("sk-proj-1234567890abcd"),
            Some("sk-p…abcd".to_owned())
        );
    }

    #[test]
    fn validates_custom_provider_urls() {
        assert_eq!(
            validate_custom_base_url("https://api.groq.com/openai/v1/").unwrap(),
            "https://api.groq.com/openai/v1"
        );
        assert_eq!(
            validate_custom_base_url("http://127.0.0.1:11434/v1").unwrap(),
            "http://127.0.0.1:11434/v1"
        );
        assert!(validate_custom_base_url("http://api.example.com/v1").is_err());
        assert!(validate_custom_base_url("https://user:pass@api.example.com/v1").is_err());
        assert!(validate_custom_base_url("https://169.254.169.254/latest").is_err());
    }
}
