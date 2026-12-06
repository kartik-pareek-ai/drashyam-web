pub mod details;
pub mod poster;
pub mod providers;
pub mod search;
pub mod streams;
pub mod subtitles;

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
};
use drashyam::providers::models::ProviderKind;

pub fn parse_provider(value: Option<&str>) -> Result<ProviderKind, Response> {
    match value {
        Some(raw) => ProviderKind::parse(raw)
            .filter(|p| web_provider(*p))
            .ok_or_else(|| {
                (
                    StatusCode::BAD_REQUEST,
                    axum::Json(serde_json::json!({ "error": "unsupported provider" })),
                )
                    .into_response()
            }),
        None => Ok(ProviderKind::MovieBox),
    }
}

pub fn web_provider(provider: ProviderKind) -> bool {
    matches!(
        provider,
        ProviderKind::MovieBox | ProviderKind::FourKHdHub | ProviderKind::Dramachi
    )
}

pub fn provider_unavailable() -> Response {
    (StatusCode::BAD_GATEWAY, axum::Json(serde_json::json!({ "error": "Provider unavailable. Try again or choose another server." }))).into_response()
}

pub fn valid_subject(provider: ProviderKind, id: &str) -> bool {
    if provider != ProviderKind::FourKHdHub {
        return true;
    }
    id.starts_with('/')
        && !id.starts_with("//")
        && !id.contains([':', '\\', '?', '#'])
        && !id.chars().any(char::is_whitespace)
}
