pub mod details;
pub mod downloads;
pub mod favorites;
pub mod history;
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
        Some(raw) => ProviderKind::parse(raw).ok_or_else(|| {
            (
                StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({ "error": format!("unknown provider: {raw}") })),
            )
                .into_response()
        }),
        None => Ok(ProviderKind::MovieBox),
    }
}

pub fn provider_error(err: drashyam::providers::models::ProviderError) -> Response {
    (
        StatusCode::BAD_GATEWAY,
        axum::Json(serde_json::json!({ "error": err.to_string() })),
    )
        .into_response()
}
