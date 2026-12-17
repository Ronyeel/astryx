//! Direct BYOK (Bring Your Own Key) HTTP adapters for Gemini, OpenAI (ChatGPT),
//! Anthropic (Claude), OpenRouter, and OpenAI-compatible custom providers.
//!
//! Reuses ASTRYX's local graph/symbol context builder and citation validation
//! pipeline so personal API keys work identically to the hosted free pool.

use serde_json::{json, Value};

use crate::ai_providers::{AiProviderKind, AiProviderRecord};

use super::context::GeminiDraft;

const SYSTEM_INSTRUCTION: &str = "You are ASTRYX, a sharp, approachable senior-engineer codebase assistant. Write naturally and directly like a teammate pairing on code—no corporate fluff or generic AI praise. Ground every claim in the provided graph, call chains, symbols, uncommitted diff, and source excerpts; never invent files, symbols, or line numbers. Lead with a direct 1-2 sentence take, then short scannable bullets. Respond with raw JSON only matching { \"explanation\": string, \"suggestions\": [{ \"title\": string, \"reason\": string, \"affectedFiles\": string[] }], \"citations\": [{ \"path\": string, \"line\": number, \"reason\": string }] }.";

pub(super) async fn explain_with_provider(
    client: &reqwest::Client,
    provider: &AiProviderRecord,
    prompt: &str,
) -> Result<(GeminiDraft, String), String> {
    let raw_text = match provider.kind {
        AiProviderKind::Gemini => call_gemini_direct(client, provider, prompt, false).await?,
        AiProviderKind::Openai | AiProviderKind::Openrouter | AiProviderKind::Custom => {
            call_openai_compatible(client, provider, prompt, false).await?
        }
        AiProviderKind::Anthropic => call_anthropic_direct(client, provider, prompt, false).await?,
    };

    let draft = parse_byok_draft(&raw_text)?;
    let model_label = format!("{} ({})", provider.model, provider.label);
    Ok((draft, model_label))
}

pub async fn ping_provider(
    client: &reqwest::Client,
    provider: &AiProviderRecord,
) -> Result<String, String> {
    let ping_prompt = "Reply with OK.";
    match provider.kind {
        AiProviderKind::Gemini => {
            let _ = call_gemini_direct(client, provider, ping_prompt, true).await?;
        }
        AiProviderKind::Openai | AiProviderKind::Openrouter | AiProviderKind::Custom => {
            let _ = call_openai_compatible(client, provider, ping_prompt, true).await?;
        }
        AiProviderKind::Anthropic => {
            let _ = call_anthropic_direct(client, provider, ping_prompt, true).await?;
        }
    }
    Ok(format!(
        "Connected to {} ({})",
        provider.label, provider.model
    ))
}

fn parse_byok_draft(raw_text: &str) -> Result<GeminiDraft, String> {
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Err("The AI provider returned an empty response.".to_owned());
    }
    if let Ok(draft) = serde_json::from_str::<GeminiDraft>(trimmed) {
        if !draft.explanation.trim().is_empty() {
            return Ok(draft);
        }
    }
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if start < end {
            if let Ok(draft) = serde_json::from_str::<GeminiDraft>(&trimmed[start..=end]) {
                if !draft.explanation.trim().is_empty() {
                    return Ok(draft);
                }
            }
        }
    }
    // Graceful fallback for local/custom models that answer in plain markdown
    // rather than strict JSON.
    Ok(GeminiDraft {
        explanation: trimmed.to_owned(),
        suggestions: Vec::new(),
        citations: Vec::new(),
    })
}

fn extract_error_message(body: &str, status: reqwest::StatusCode, provider_label: &str) -> String {
    let parsed = serde_json::from_str::<Value>(body).ok();
    let message = parsed.as_ref().and_then(|value| {
        value
            .pointer("/error/message")
            .or_else(|| value.get("error"))
            .or_else(|| value.get("message"))
            .and_then(Value::as_str)
    });
    match message {
        Some(msg) if !msg.trim().is_empty() => format!(
            "{provider_label} returned HTTP {}: {}",
            status.as_u16(),
            msg.trim().chars().take(260).collect::<String>()
        ),
        _ => format!("{provider_label} returned HTTP {}.", status.as_u16()),
    }
}

async fn call_gemini_direct(
    client: &reqwest::Client,
    provider: &AiProviderRecord,
    prompt: &str,
    ping: bool,
) -> Result<String, String> {
    let model = provider.model.trim_start_matches("models/");
    let url =
        format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent");
    let mut generation_config = json!({
        "temperature": 0.2,
        "maxOutputTokens": if ping { 16 } else { 2048 }
    });
    if !ping {
        generation_config["responseMimeType"] = json!("application/json");
    }
    let body = json!({
        "systemInstruction": { "parts": [{ "text": SYSTEM_INSTRUCTION }] },
        "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
        "generationConfig": generation_config
    });

    let response = client
        .post(&url)
        .header("x-goog-api-key", provider.api_key.trim())
        .json(&body)
        .send()
        .await
        .map_err(|_| "Could not reach the Google Gemini API.".to_owned())?;

    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|_| "Google Gemini returned an unreadable response.".to_owned())?;
    if !status.is_success() {
        return Err(extract_error_message(&text, status, &provider.label));
    }

    let parsed: Value = serde_json::from_str(&text)
        .map_err(|_| "Google Gemini returned invalid JSON.".to_owned())?;
    parsed
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter_map(|part| part.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "Google Gemini returned no response text.".to_owned())
}

async fn call_openai_compatible(
    client: &reqwest::Client,
    provider: &AiProviderRecord,
    prompt: &str,
    ping: bool,
) -> Result<String, String> {
    let base = match provider.kind {
        AiProviderKind::Openai => "https://api.openai.com/v1",
        AiProviderKind::Openrouter => "https://openrouter.ai/api/v1",
        AiProviderKind::Custom => provider
            .base_url
            .as_deref()
            .ok_or_else(|| "Custom provider is missing a base URL.".to_owned())?,
        _ => unreachable!(),
    };
    let endpoint = if base.ends_with("/chat/completions") {
        base.to_owned()
    } else {
        format!("{}/chat/completions", base.trim_end_matches('/'))
    };

    let mut body = json!({
        "model": provider.model,
        "temperature": 0.2,
        "max_tokens": if ping { 16 } else { 2048 },
        "messages": [
            { "role": "system", "content": SYSTEM_INSTRUCTION },
            { "role": "user", "content": prompt }
        ]
    });
    if !ping
        && matches!(
            provider.kind,
            AiProviderKind::Openai | AiProviderKind::Openrouter
        )
    {
        body["response_format"] = json!({ "type": "json_object" });
    }

    let mut req = client.post(&endpoint).json(&body);
    let key = provider.api_key.trim();
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    if provider.kind == AiProviderKind::Openrouter {
        req = req
            .header("HTTP-Referer", "https://github.com/Ronyeel/astryx")
            .header("X-Title", "ASTRYX");
    }

    let response = req.send().await.map_err(|_| {
        format!(
            "Could not reach {}. Check the endpoint URL and network.",
            provider.label
        )
    })?;

    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|_| format!("{} returned an unreadable response.", provider.label))?;
    if !status.is_success() {
        return Err(extract_error_message(&text, status, &provider.label));
    }

    let parsed: Value = serde_json::from_str(&text)
        .map_err(|_| format!("{} returned invalid JSON.", provider.label))?;
    let content = parsed.pointer("/choices/0/message/content");
    if let Some(s) = content.and_then(Value::as_str) {
        if !s.trim().is_empty() {
            return Ok(s.to_owned());
        }
    }
    if let Some(parts) = content.and_then(Value::as_array) {
        let joined = parts
            .iter()
            .filter_map(|part| part.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n");
        if !joined.trim().is_empty() {
            return Ok(joined);
        }
    }
    Err(format!("{} returned no response text.", provider.label))
}

async fn call_anthropic_direct(
    client: &reqwest::Client,
    provider: &AiProviderRecord,
    prompt: &str,
    ping: bool,
) -> Result<String, String> {
    let body = json!({
        "model": provider.model,
        "max_tokens": if ping { 16 } else { 2048 },
        "temperature": 0.2,
        "system": SYSTEM_INSTRUCTION,
        "messages": [
            { "role": "user", "content": prompt }
        ]
    });

    let response = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", provider.api_key.trim())
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(|_| "Could not reach the Anthropic API.".to_owned())?;

    let status = response.status();
    let text = response
        .text()
        .await
        .map_err(|_| "Anthropic returned an unreadable response.".to_owned())?;
    if !status.is_success() {
        return Err(extract_error_message(&text, status, &provider.label));
    }

    let parsed: Value =
        serde_json::from_str(&text).map_err(|_| "Anthropic returned invalid JSON.".to_owned())?;
    parsed
        .get("content")
        .and_then(Value::as_array)
        .map(|blocks| {
            blocks
                .iter()
                .filter_map(|block| block.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "Anthropic returned no response text.".to_owned())
}

#[cfg(test)]
mod tests {
    use super::parse_byok_draft;

    #[test]
    fn parses_strict_json_and_fenced_json_and_prose_fallback() {
        let strict =
            parse_byok_draft(r#"{"explanation":"Hello","suggestions":[],"citations":[]}"#).unwrap();
        assert_eq!(strict.explanation, "Hello");

        let fenced = parse_byok_draft(
            "```json\n{\"explanation\":\"Fenced\",\"suggestions\":[],\"citations\":[]}\n```",
        )
        .unwrap();
        assert_eq!(fenced.explanation, "Fenced");

        let prose = parse_byok_draft("Plain markdown answer from a local model.").unwrap();
        assert_eq!(
            prose.explanation,
            "Plain markdown answer from a local model."
        );
    }
}
