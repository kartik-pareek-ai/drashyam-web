use std::sync::Arc;

use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use serde::Deserialize;
use url::Url;

use crate::ssrf::public_addrs;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct PosterQuery {
    pub url: String,
}

const MAX_POSTER_BYTES: usize = 8 * 1024 * 1024;
/// Whole-fetch deadline (connect + redirects + body) so a trickling upstream
/// cannot hold a request open indefinitely.
const POSTER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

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

/// Fetch an image URL with the SSRF guard applied to every redirect hop and
/// a hard size cap. Returns the body bytes on success.
async fn fetch_image(state: &AppState, url: &str) -> Option<Vec<u8>> {
    let mut current = url.to_string();
    for _hop in 0..=3 {
        let (domain, addrs) = public_addrs(&current).await?;
        // Pin DNS to the validated addresses (rebinding defence).
        let client = match domain {
            Some(d) => state.pinned_client(&d, &addrs),
            None => state.http_stream.clone(),
        };
        let resp = client.get(&current).send().await.ok()?;
        if resp.status().is_redirection() {
            let location = resp
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            drop(resp);
            current = Url::parse(&current)
                .ok()?
                .join(&location?)
                .ok()?
                .to_string();
            continue;
        }
        if !resp.status().is_success() {
            return None;
        }
        let mut body = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.ok()?;
            if body.len() + chunk.len() > MAX_POSTER_BYTES {
                return None;
            }
            body.extend_from_slice(&chunk);
        }
        return Some(body);
    }
    None
}

/// GET /api/poster?url=... — image proxy so posters load without CORS issues.
pub async fn poster(
    State(state): State<Arc<AppState>>,
    Query(query): Query<PosterQuery>,
) -> Response {
    if !(query.url.starts_with("http://") || query.url.starts_with("https://")) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    // One deadline covers the safety check (incl. its DNS lookup), every
    // redirect hop, and the body read — a trickling upstream cannot hold the
    // request open.
    let fetched = tokio::time::timeout(POSTER_TIMEOUT, async {
        if public_addrs(&query.url).await.is_none() {
            return Some(None);
        }
        Some(fetch_image(&state, &query.url).await)
    })
    .await;
    let bytes = match fetched {
        Ok(Some(Some(b))) => b,
        Ok(Some(None)) => return StatusCode::FORBIDDEN.into_response(),
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let mime = sniff_image_mime(&bytes);
    if mime == "application/octet-stream" {
        // Not actually an image — refuse to relay arbitrary public content.
        return StatusCode::NOT_FOUND.into_response();
    }
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "public, max-age=86400"),
        ],
        bytes,
    )
        .into_response()
}
