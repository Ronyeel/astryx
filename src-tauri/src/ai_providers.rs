//! Local-only BYOK (Bring Your Own Key) AI provider store for ASTRYX.
//!
//! Stores provider metadata in `<app_local_data_dir>/ai_providers.json` and
//! persists raw API keys in the OS keyring (Linux Secret Service, macOS
//! Keychain, Windows Credential Manager) via `keyring`. Automatically migrates
//! any legacy plaintext keys into the OS keyring and scrubs them from JSON.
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

const KEYRING_SERVICE: &str = "dev.astryx.desktop";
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

/// Runtime provider record with resolved secret key (kept strictly inside Rust).
#[derive(Clone, Debug)]
pub struct AiProviderRecord {
    pub label: String,
    pub kind: AiProviderKind,
    pub model: String,
    pub base_url: Option<String>,
    pub api_key: String,
}

/// On-disk metadata record. `api_key` is omitted whenever stored in OS keyring.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProviderMeta {
    id: String,
    label: String,
    kind: AiProviderKind,
    model: String,
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    has_api_key: bool,
    #[serde(default)]
    api_key_hint: Option<String>,
    #[serde(default)]
    stored_in_keyring: bool,
    /// Legacy or headless-fallback field; always cleared once stored in OS keyring.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    api_key: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredProviders {
    active_provider_id: Option<String>,
    providers: Vec<StoredProviderMeta>,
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

fn keyring_entry(provider_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, &format!("ai-provider:{provider_id}"))
        .map_err(|_| "Could not access OS keyring entry.".to_owned())
}

fn save_secret_to_keyring(provider_id: &str, secret: &str) -> bool {
    if secret.trim().is_empty() {
        delete_secret_from_keyring(provider_id);
        return true;
    }
    match keyring_entry(provider_id).and_then(|entry| {
        entry
            .set_password(secret)
            .map_err(|error| error.to_string())
    }) {
        Ok(()) => true,
        Err(error) => {
            tracing::warn!(%error, "OS keyring unavailable; falling back to 0600 local storage");
            false
        }
    }
}

fn read_secret_from_keyring(provider_id: &str) -> Option<String> {
    keyring_entry(provider_id)
        .ok()
        .and_then(|entry| entry.get_password().ok())
        .filter(|value| !value.trim().is_empty())
}

fn delete_secret_from_keyring(provider_id: &str) {
    if let Ok(entry) = keyring_entry(provider_id) {
        let _ = entry.delete_credential();
    }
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

impl From<&StoredProviderMeta> for AiProviderSummary {
    fn from(meta: &StoredProviderMeta) -> Self {
        let has_api_key = meta.has_api_key || !meta.api_key.trim().is_empty();
        let api_key_hint = meta
            .api_key_hint
            .clone()
            .or_else(|| mask_api_key(&meta.api_key));
        Self {
            id: meta.id.clone(),
            label: meta.label.clone(),
            kind: meta.kind,
            model: meta.model.clone(),
            base_url: meta.base_url.clone(),
            has_api_key,
            api_key_hint,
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

fn resolve_record(meta: &StoredProviderMeta) -> AiProviderRecord {
    let api_key = if meta.stored_in_keyring {
        read_secret_from_keyring(&meta.id).unwrap_or_else(|| meta.api_key.clone())
    } else if !meta.api_key.is_empty() {
        meta.api_key.clone()
    } else {
        read_secret_from_keyring(&meta.id).unwrap_or_default()
    };
    AiProviderRecord {
        label: meta.label.clone(),
        kind: meta.kind,
        model: meta.model.clone(),
        base_url: meta.base_url.clone(),
        api_key,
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
    let mut store = serde_json::from_str::<StoredProviders>(&raw)
        .map_err(|_| "Saved AI provider settings could not be parsed.".to_owned())?;

    // Transparently migrate any legacy plaintext keys into the OS keyring.
    let mut migrated = false;
    for provider in &mut store.providers {
        if !provider.api_key.trim().is_empty()
            && !provider.stored_in_keyring
            && save_secret_to_keyring(&provider.id, &provider.api_key)
        {
            provider.has_api_key = true;
            provider.api_key_hint = mask_api_key(&provider.api_key);
            provider.stored_in_keyring = true;
            provider.api_key.clear();
            migrated = true;
        }
    }
    if migrated {
        let _ = write_store_to_path(path, &store);
    }

    Ok(store)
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
        .iter()
        .find(|item| item.id == active_id)
        .map(resolve_record))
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

    let existing_record = existing_index.map(|idx| resolve_record(&store.providers[idx]));
    let final_key = if let Some(key) = incoming_key {
        key.to_owned()
    } else if let Some(existing) = existing_record {
        existing.api_key
    } else {
        String::new()
    };

    let key_optional =
        input.kind == AiProviderKind::Custom && is_loopback_base_url(base_url.as_deref());
    if final_key.is_empty() && !key_optional {
        return Err("Enter an API key for this provider.".to_owned());
    }

    let provider_id = if let Some(idx) = existing_index {
        store.providers[idx].id.clone()
    } else {
        if store.providers.len() >= MAX_PROVIDERS {
            return Err("You can save up to 20 AI provider profiles.".to_owned());
        }
        Uuid::new_v4().to_string()
    };

    let stored_in_keyring = if final_key.is_empty() {
        delete_secret_from_keyring(&provider_id);
        false
    } else {
        save_secret_to_keyring(&provider_id, &final_key)
    };

    let meta = StoredProviderMeta {
        id: provider_id.clone(),
        label,
        kind: input.kind,
        model,
        base_url,
        has_api_key: !final_key.is_empty(),
        api_key_hint: mask_api_key(&final_key),
        stored_in_keyring,
        api_key: if stored_in_keyring {
            String::new()
        } else {
            final_key
        },
    };

    if let Some(idx) = existing_index {
        store.providers[idx] = meta;
    } else {
        store.providers.push(meta);
    }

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
    delete_secret_from_keyring(&id);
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
            .iter()
            .find(|item| item.id == id)
            .map(resolve_record)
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
