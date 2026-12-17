//! Direct BYOK (Bring Your Own Key) HTTP adapters for Gemini, OpenAI (ChatGPT),
//! Anthropic (Claude), OpenRouter, and OpenAI-compatible custom providers.
//!
//! Supports bounded multi-turn read-only tool calling (`search_scanned_files`,
//! `read_scanned_file`, `inspect_architecture`) across Gemini, OpenAI/OpenRouter,
//! and Anthropic so personal API keys have full parity with the hosted pool.

use std::collections::HashSet;

use serde_json::{json, Value};

use crate::ai_providers::{AiProviderKind, AiProviderRecord};

use super::{
    context::{extract_candidate_and_calls, user_message, GeminiDraft},
    emit_ai_activity,
    tools::{run_agent_tool, AgentToolContext},
};

const MAX_BYOK_TOOL_ROUNDS: usize = 4;
const MAX_BYOK_TOOL_CALLS: usize = 10;

const SYSTEM_INSTRUCTION: &str = "You are ASTRYX, a sharp, approachable senior-engineer codebase assistant. Write naturally and directly like a teammate pairing on code—no corporate fluff or generic AI praise. Ground every claim in the provided graph, call chains, symbols, uncommitted diff, and source excerpts; never invent files, symbols, or line numbers. Use the declared read-only tools when you need to inspect additional files across the codebase. Lead with a direct 1-2 sentence take, then short scannable bullets. Respond with raw JSON only matching { \"explanation\": string, \"suggestions\": [{ \"title\": string, \"reason\": string, \"affectedFiles\": string[] }], \"citations\": [{ \"path\": string, \"line\": number, \"reason\": string }] }.";

pub(super) async fn explain_with_provider(
    tool_ctx: &mut AgentToolContext<'_>,
    provider: &AiProviderRecord,
    prompt: &str,
) -> Result<(GeminiDraft, String), String> {
    let raw_text = match provider.kind {
        AiProviderKind::Gemini => run_gemini_loop(tool_ctx, provider, prompt).await?,
        AiProviderKind::Openai | AiProviderKind::Openrouter | AiProviderKind::Custom => {
            run_openai_loop(tool_ctx, provider, prompt).await?
        }
        AiProviderKind::Anthropic => run_anthropic_loop(tool_ctx, provider, prompt).await?,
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
            let body = json!({
                "contents": [{ "role": "user", "parts": [{ "text": ping_prompt }] }],
                "generationConfig": { "temperature": 0.2, "maxOutputTokens": 16 }
            });
            let _ = post_gemini_raw(client, provider, &body).await?;
        }
        AiProviderKind::Openai | AiProviderKind::Openrouter | AiProviderKind::Custom => {
            let body = json!({
                "model": provider.model,
                "temperature": 0.2,
                "max_tokens": 16,
                "messages": [{ "role": "user", "content": ping_prompt }]
            });
            let _ = post_openai_raw(client, provider, &body).await?;
        }
        AiProviderKind::Anthropic => {
            let body = json!({
                "model": provider.model,
                "max_tokens": 16,
                "messages": [{ "role": "user", "content": ping_prompt }]
            });
            let _ = post_anthropic_raw(client, provider, &body).await?;
        }
    }
    Ok(format!(
        "Connected to {} ({})",
        provider.label, provider.model
    ))
}

fn gemini_tool_declarations() -> Value {
    json!([{
        "functionDeclarations": [
            {
                "name": "search_scanned_files",
                "description": "Search file paths in the current local analysis. Does not read file contents.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "query": { "type": "STRING", "description": "A short filename or path fragment." }
                    },
                    "required": ["query"]
                }
            },
            {
                "name": "read_scanned_file",
                "description": "Read a bounded excerpt from a scanned project file.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "relativePath": { "type": "STRING", "description": "Exact relative path from the scan." },
                        "startLine": { "type": "INTEGER", "description": "Optional 1-based starting line number." }
                    },
                    "required": ["relativePath"]
                }
            },
            {
                "name": "inspect_architecture",
                "description": "Inspect measured file dependencies around a scanned file or overview.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "focusPath": { "type": "STRING", "description": "Optional scanned file path." }
                    }
                }
            }
        ]
    }])
}

fn openai_tool_declarations() -> Value {
    json!([
        {
            "type": "function",
            "function": {
                "name": "search_scanned_files",
                "description": "Search file paths in the current local analysis. Does not read file contents.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "query": { "type": "string", "description": "A short filename or path fragment." }
                    },
                    "required": ["query"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "read_scanned_file",
                "description": "Read a bounded excerpt from a scanned project file.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "relativePath": { "type": "string", "description": "Exact relative path from the scan." },
                        "startLine": { "type": "integer", "description": "Optional 1-based starting line number." }
                    },
                    "required": ["relativePath"]
                }
            }
        },
        {
            "type": "function",
            "function": {
                "name": "inspect_architecture",
                "description": "Inspect measured file dependencies around a scanned file or overview.",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "focusPath": { "type": "string", "description": "Optional scanned file path." }
                    }
                }
            }
        }
    ])
}

fn anthropic_tool_declarations() -> Value {
    json!([
        {
            "name": "search_scanned_files",
            "description": "Search file paths in the current local analysis. Does not read file contents.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "A short filename or path fragment." }
                },
                "required": ["query"]
            }
        },
        {
            "name": "read_scanned_file",
            "description": "Read a bounded excerpt from a scanned project file.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "relativePath": { "type": "string", "description": "Exact relative path from the scan." },
                    "startLine": { "type": "integer", "description": "Optional 1-based starting line number." }
                },
                "required": ["relativePath"]
            }
        },
        {
            "name": "inspect_architecture",
            "description": "Inspect measured file dependencies around a scanned file or overview.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "focusPath": { "type": "string", "description": "Optional scanned file path." }
                }
            }
        }
    ])
}

async fn execute_bounded_tool(
    tool_ctx: &mut AgentToolContext<'_>,
    tool_call_count: &mut usize,
    seen_calls: &mut HashSet<String>,
    name: &str,
    args: &Value,
) -> Value {
    if *tool_call_count >= MAX_BYOK_TOOL_CALLS {
        return json!({ "error": "Tool call limit reached. Answer concisely from available evidence." });
    }
    let call_key = format!("{name}:{args}");
    if !seen_calls.insert(call_key) {
        return json!({ "error": "Already inspected with identical arguments. Answer from existing evidence." });
    }
    *tool_call_count += 1;
    match run_agent_tool(tool_ctx, name, args).await {
        Ok(result) => result,
        Err(message) => json!({ "error": message }),
    }
}

async fn run_gemini_loop(
    tool_ctx: &mut AgentToolContext<'_>,
    provider: &AiProviderRecord,
    prompt: &str,
) -> Result<String, String> {
    let mut contents = vec![user_message(prompt)];
    let mut tool_call_count = 0usize;
    let mut seen_calls = HashSet::new();

    for round in 0..=MAX_BYOK_TOOL_ROUNDS {
        let allow_tools = round < MAX_BYOK_TOOL_ROUNDS && tool_call_count < MAX_BYOK_TOOL_CALLS;
        emit_ai_activity(
            tool_ctx.app,
            tool_ctx.project_id,
            tool_ctx.analysis_id,
            true,
            "think",
            Some(provider.model.as_str()),
            None,
            if round == 0 {
                format!("Synthesizing with {}…", provider.label)
            } else {
                "Analyzing gathered file evidence…".to_owned()
            },
        );

        let mut body = json!({
            "systemInstruction": { "parts": [{ "text": SYSTEM_INSTRUCTION }] },
            "contents": contents,
            "generationConfig": {
                "temperature": 0.2,
                "maxOutputTokens": 2048
            }
        });
        if allow_tools {
            body["tools"] = gemini_tool_declarations();
        } else {
            body["generationConfig"]["responseMimeType"] = json!("application/json");
        }

        let parsed = post_gemini_raw(&tool_ctx.state.http_client, provider, &body).await?;
        let (candidate_content, tool_calls) = extract_candidate_and_calls(&parsed)?;
        if tool_calls.is_empty() {
            return extract_gemini_text(&parsed);
        }
        if !allow_tools {
            return Err("The AI agent reached its safe read-only tool limit.".to_owned());
        }

        contents.push(candidate_content);
        let mut function_responses = Vec::with_capacity(tool_calls.len());
        for (name, args) in tool_calls {
            let result = execute_bounded_tool(
                tool_ctx,
                &mut tool_call_count,
                &mut seen_calls,
                &name,
                &args,
            )
            .await;
            function_responses.push(json!({
                "functionResponse": {
                    "name": name,
                    "response": result
                }
            }));
        }
        contents.push(json!({
            "role": "user",
            "parts": function_responses
        }));
    }

    Err("The AI agent could not finish within the tool limit.".to_owned())
}

async fn run_openai_loop(
    tool_ctx: &mut AgentToolContext<'_>,
    provider: &AiProviderRecord,
    prompt: &str,
) -> Result<String, String> {
    let mut messages = vec![
        json!({ "role": "system", "content": SYSTEM_INSTRUCTION }),
        json!({ "role": "user", "content": prompt }),
    ];
    let mut tool_call_count = 0usize;
    let mut seen_calls = HashSet::new();
    let mut tools_supported = true;

    for round in 0..=MAX_BYOK_TOOL_ROUNDS {
        let allow_tools = tools_supported
            && round < MAX_BYOK_TOOL_ROUNDS
            && tool_call_count < MAX_BYOK_TOOL_CALLS;
        emit_ai_activity(
            tool_ctx.app,
            tool_ctx.project_id,
            tool_ctx.analysis_id,
            true,
            "think",
            Some(provider.model.as_str()),
            None,
            if round == 0 {
                format!("Synthesizing with {}…", provider.label)
            } else {
                "Analyzing gathered file evidence…".to_owned()
            },
        );

        let mut body = json!({
            "model": provider.model,
            "temperature": 0.2,
            "max_tokens": 2048,
            "messages": messages
        });
        if allow_tools {
            body["tools"] = openai_tool_declarations();
            body["tool_choice"] = json!("auto");
        } else if matches!(
            provider.kind,
            AiProviderKind::Openai | AiProviderKind::Openrouter
        ) {
            body["response_format"] = json!({ "type": "json_object" });
        }

        let parsed = match post_openai_raw(&tool_ctx.state.http_client, provider, &body).await {
            Ok(val) => val,
            Err(err) if allow_tools && provider.kind == AiProviderKind::Custom && round == 0 => {
                // Gracefully fall back for local models (e.g. older Ollama models) that reject `tools`.
                tracing::debug!(%err, "Custom OpenAI endpoint rejected tool declarations; retrying without tools");
                tools_supported = false;
                let fallback_body = json!({
                    "model": provider.model,
                    "temperature": 0.2,
                    "max_tokens": 2048,
                    "messages": messages
                });
                post_openai_raw(&tool_ctx.state.http_client, provider, &fallback_body).await?
            }
            Err(err) => return Err(err),
        };

        let message = parsed
            .pointer("/choices/0/message")
            .cloned()
            .ok_or_else(|| format!("{} returned no response message.", provider.label))?;
        let tool_calls = message
            .get("tool_calls")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        if tool_calls.is_empty() {
            return extract_openai_text(&message, &provider.label);
        }
        if !allow_tools {
            return Err("The AI agent reached its safe read-only tool limit.".to_owned());
        }

        messages.push(message);
        for call in tool_calls {
            let call_id = call
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("call_0")
                .to_owned();
            let name = call
                .pointer("/function/name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let raw_args = call
                .pointer("/function/arguments")
                .and_then(Value::as_str)
                .unwrap_or("{}");
            let args = serde_json::from_str::<Value>(raw_args).unwrap_or_else(|_| json!({}));
            let result = execute_bounded_tool(
                tool_ctx,
                &mut tool_call_count,
                &mut seen_calls,
                &name,
                &args,
            )
            .await;
            messages.push(json!({
                "role": "tool",
                "tool_call_id": call_id,
                "content": result.to_string()
            }));
        }
    }

    Err("The AI agent could not finish within the tool limit.".to_owned())
}

async fn run_anthropic_loop(
    tool_ctx: &mut AgentToolContext<'_>,
    provider: &AiProviderRecord,
    prompt: &str,
) -> Result<String, String> {
    let mut messages = vec![json!({ "role": "user", "content": prompt })];
    let mut tool_call_count = 0usize;
    let mut seen_calls = HashSet::new();

    for round in 0..=MAX_BYOK_TOOL_ROUNDS {
        let allow_tools = round < MAX_BYOK_TOOL_ROUNDS && tool_call_count < MAX_BYOK_TOOL_CALLS;
        emit_ai_activity(
            tool_ctx.app,
            tool_ctx.project_id,
            tool_ctx.analysis_id,
            true,
            "think",
            Some(provider.model.as_str()),
            None,
            if round == 0 {
                format!("Synthesizing with {}…", provider.label)
            } else {
                "Analyzing gathered file evidence…".to_owned()
            },
        );

        let mut body = json!({
            "model": provider.model,
            "max_tokens": 2048,
            "temperature": 0.2,
            "system": SYSTEM_INSTRUCTION,
            "messages": messages
        });
        if allow_tools {
            body["tools"] = anthropic_tool_declarations();
        }

        let parsed = post_anthropic_raw(&tool_ctx.state.http_client, provider, &body).await?;
        let blocks = parsed
            .get("content")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| "Anthropic returned no response content.".to_owned())?;

        let tool_uses: Vec<(String, String, Value)> = blocks
            .iter()
            .filter_map(|block| {
                if block.get("type").and_then(Value::as_str) != Some("tool_use") {
                    return None;
                }
                let id = block.get("id")?.as_str()?.to_owned();
                let name = block.get("name")?.as_str()?.to_owned();
                let input = block.get("input").cloned().unwrap_or_else(|| json!({}));
                Some((id, name, input))
            })
            .collect();

        if tool_uses.is_empty() {
            let text = blocks
                .iter()
                .filter_map(|block| {
                    if block.get("type").and_then(Value::as_str) == Some("text") {
                        block.get("text").and_then(Value::as_str)
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>()
                .join("\n");
            if text.trim().is_empty() {
                return Err("Anthropic returned no response text.".to_owned());
            }
            return Ok(text);
        }
        if !allow_tools {
            return Err("The AI agent reached its safe read-only tool limit.".to_owned());
        }

        messages.push(json!({ "role": "assistant", "content": blocks }));
        let mut tool_results = Vec::with_capacity(tool_uses.len());
        for (id, name, input) in tool_uses {
            let result = execute_bounded_tool(
                tool_ctx,
                &mut tool_call_count,
                &mut seen_calls,
                &name,
                &input,
            )
            .await;
            tool_results.push(json!({
                "type": "tool_result",
                "tool_use_id": id,
                "content": result.to_string()
            }));
        }
        messages.push(json!({ "role": "user", "content": tool_results }));
    }

    Err("The AI agent could not finish within the tool limit.".to_owned())
}

fn extract_gemini_text(parsed: &Value) -> Result<String, String> {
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

fn extract_openai_text(message: &Value, label: &str) -> Result<String, String> {
    let content = message.get("content");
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
    Err(format!("{label} returned no response text."))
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

async fn post_gemini_raw(
    client: &reqwest::Client,
    provider: &AiProviderRecord,
    body: &Value,
) -> Result<Value, String> {
    let model = provider.model.trim_start_matches("models/");
    let url =
        format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent");
    let response = client
        .post(&url)
        .header("x-goog-api-key", provider.api_key.trim())
        .json(body)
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
    serde_json::from_str::<Value>(&text)
        .map_err(|_| "Google Gemini returned invalid JSON.".to_owned())
}

async fn post_openai_raw(
    client: &reqwest::Client,
    provider: &AiProviderRecord,
    body: &Value,
) -> Result<Value, String> {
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

    let mut req = client.post(&endpoint).json(body);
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
    serde_json::from_str::<Value>(&text)
        .map_err(|_| format!("{} returned invalid JSON.", provider.label))
}

async fn post_anthropic_raw(
    client: &reqwest::Client,
    provider: &AiProviderRecord,
    body: &Value,
) -> Result<Value, String> {
    let response = client
        .post("https://api.anthropic.com/v1/messages")
        .header("x-api-key", provider.api_key.trim())
        .header("anthropic-version", "2023-06-01")
        .json(body)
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
    serde_json::from_str::<Value>(&text).map_err(|_| "Anthropic returned invalid JSON.".to_owned())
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
