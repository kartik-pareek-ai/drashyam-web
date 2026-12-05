use std::sync::Arc;

use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;

use crate::ssrf::is_safe_url;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct PosterQuery {
    pub url: String,
}

fn sniff_image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
        "image/png"
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "application/octet-stream"
    }
}

/// GET /api/poster?url=... — image proxy so posters load without CORS issues.
pub async fn poster(
    State(state): State<Arc<AppState>>,
    Query(query): Query<PosterQuery>,
) -> Response {
    if !(query.url.starts_with("http://") || query.url.starts_with("https://")) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    if !is_safe_url(&query.url).await {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(bytes) = state.service.fetch_poster_bytes(&query.url).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mime = sniff_image_mime(&bytes);
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        bytes,
    )
        .into_response()
}
