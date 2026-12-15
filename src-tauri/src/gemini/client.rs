//! HTTP client for forwarding Gemini requests to the Supabase Edge Function.
//!
//! Restricts target URLs to HTTPS Supabase endpoints (or localhost in dev) and
//! classifies transient HTTP/network errors as retryable for model fallback.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageQuota {
    pub window_5h_used: u32,
    pub window_5h_limit: u32,
    pub window_5h_reset_at: Option<String>,
    pub weekly_used: u32,
    pub weekly_limit: u32,
    pub weekly_reset_at: Option<String>,
}

pub(super) struct GeminiRunResponse {
    pub gemini: Value,
    pub run_id: String,
    pub model: String,
    pub usage: Option<AiUsageQuota>,
}

pub(super) enum RequestFailure {
    Retryable(String),
    Fatal(String),
}

pub(super) fn supabase_function_url(supabase_url: &str) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(supabase_url.trim_end_matches('/'))
        .map_err(|_| "The ASTRYX AI service URL is invalid.".to_owned())?;
    let host = url.host_str().unwrap_or_default();
    let is_supabase = host.ends_with(".supabase.co");
    let is_local = matches!(host, "localhost" | "127.0.0.1") && url.scheme() == "http";
    if (!is_supabase && !is_local)
        || (is_supabase && url.scheme() != "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || !matches!(url.path(), "" | "/")
    {
        return Err("The ASTRYX AI service URL is invalid.".to_owned());
    }
    url.set_path("/functions/v1/gemini-explain");
    Ok(url)
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn request_gemini(
    client: &reqwest::Client,
    endpoint: &reqwest::Url,
    publishable_key: &str,
    access_token: &str,
    contents: &[Value],
    run_id: Option<&str>,
    model: Option<&str>,
    allow_tools: bool,
) -> Result<GeminiRunResponse, RequestFailure> {
    let mut body = json!({
        "contents": contents,
        "allowTools": allow_tools
    });
    if let Some(model) = model {
        body["model"] = json!(model);
    }
    if let Some(run_id) = run_id {
        body["runId"] = json!(run_id);
    }
    let response = client
        .post(endpoint.clone())
        .header("apikey", publishable_key)
        .bearer_auth(access_token)
        .json(&body)
        .send()
        .await
        .map_err(|_| {
            RequestFailure::Retryable("The ASTRYX AI service could not be reached.".to_owned())
        })?;

    let status = response.status();
    let response_body = response.text().await.map_err(|_| {
        RequestFailure::Retryable("The Gemini service returned an unreadable response.".to_owned())
    })?;

    let service_message = serde_json::from_str::<Value>(&response_body)
        .ok()
        .and_then(|body| {
            body.get("error")
                .or_else(|| body.get("message"))?
                .as_str()
                .map(str::to_owned)
        });
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Err(RequestFailure::Fatal(match service_message.as_deref() {
            Some(message) => format!(
                "The Supabase AI endpoint rejected authentication (HTTP 401): {}",
                message.chars().take(240).collect::<String>()
            ),
            None => {
                "The Supabase AI endpoint rejected authentication (HTTP 401). Refresh your Google sign-in."
                    .to_owned()
            }
        }));
    }
    if !status.is_success() {
        let message = if let Some(message) = service_message {
            message.chars().take(300).collect()
        } else if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
            "The AI request limit has been reached. Please try again later.".to_owned()
        } else {
            format!(
                "The AI service returned HTTP {} without an error message. Check the Supabase Edge Function deployment and configuration.",
                status.as_u16()
            )
        };
        // HTTP 429 from the Edge Function means the user's own rate limit was reached
        // (model-capacity 429s are already retried server-side and returned as 503).
        return Err(if status.is_server_error() {
            RequestFailure::Retryable(message)
        } else {
            RequestFailure::Fatal(message)
        });
    }

    let response: Value = serde_json::from_str(&response_body).map_err(|_| {
        RequestFailure::Retryable("The AI service returned an unreadable response.".to_owned())
    })?;
    Ok(GeminiRunResponse {
        gemini: response.get("gemini").cloned().ok_or_else(|| {
            RequestFailure::Retryable("The AI service returned an invalid response.".to_owned())
        })?,
        run_id: response
            .get("runId")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                RequestFailure::Retryable("The AI service returned an invalid run ID.".to_owned())
            })?
            .to_owned(),
        model: response
            .get("model")
            .and_then(Value::as_str)
            .ok_or_else(|| {
                RequestFailure::Retryable("The AI service returned an invalid model.".to_owned())
            })?
            .to_owned(),
        usage: response
            .get("usage")
            .cloned()
            .and_then(|value| serde_json::from_value::<AiUsageQuota>(value).ok()),
    })
}

#[cfg(test)]
mod tests {
    use super::supabase_function_url;

    #[test]
    fn limits_service_urls_to_supabase_and_local_development() {
        assert_eq!(
            supabase_function_url("https://project.supabase.co")
                .unwrap()
                .as_str(),
            "https://project.supabase.co/functions/v1/gemini-explain"
        );
        assert!(supabase_function_url("https://example.com").is_err());
        assert!(supabase_function_url("https://project.supabase.co/path").is_err());
        assert!(supabase_function_url("http://project.supabase.co").is_err());
        assert!(supabase_function_url("http://127.0.0.1:54321").is_ok());
    }
}
