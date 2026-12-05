use std::sync::Arc;

use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use serde::Deserialize;

use crate::proxy::headers::build_headers;
use crate::proxy::manifest::{rewrite_m3u8, rewrite_mpd};
use crate::state::{AppState, StreamKind};

#[derive(Debug, Deserialize)]
pub struct ProxyQuery {
    /// Absolute upstream URL to proxy (segment, subtitle, key file...).
    /// When absent, the session's own URL is used (manifest or direct file).
    pub u: Option<String>,
}

fn proxy_base(session_id: &str) -> String {
    format!("/api/proxy/{session_id}")
}

fn error_response(status: StatusCode, message: &str) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

/// GET /api/proxy/{session}?u=<optional upstream override>
///
/// - No `u`: serves the session URL itself. For DASH/HLS sessions this returns
///   the rewritten manifest; for file sessions it streams the media.
/// - With `u`: streams that absolute upstream URL with the session's headers
///   (used for segments, subtitles, encryption keys).
pub async fn proxy_handler(
    State(state): State<Arc<AppState>>,
    Path(session_id): Path<String>,
    Query(query): Query<ProxyQuery>,
    headers: HeaderMap,
) -> Response {
    let Some(session) = state.get_session(&session_id) else {
        return error_response(StatusCode::NOT_FOUND, "unknown or expired session");
    };

    let has_override = query.u.is_some();
    let target_url = match query.u {
        Some(u) if u.starts_with("http://") || u.starts_with("https://") => u,
        Some(_) => return error_response(StatusCode::BAD_REQUEST, "invalid upstream url"),
        None => session.url.clone(),
    };

    // `u` overrides always fetch concrete files; manifests only come from the
    // session URL itself.
    let is_manifest = !has_override && matches!(session.kind, StreamKind::Dash | StreamKind::Hls);

    let upstream_headers = build_headers(&session.headers, &target_url);

    let mut request = state.http.get(&target_url);
    for (name, value) in upstream_headers {
        request = request.header(name.as_str(), value.as_str());
    }
    // Forward the client's Range header for seekable playback.
    if let Some(range) = headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        request = request.header(header::RANGE, range);
    }
    if let Some(if_range) = headers
        .get(header::IF_RANGE)
        .and_then(|v| v.to_str().ok())
    {
        request = request.header(header::IF_RANGE, if_range);
    }

    let upstream = match request.send().await {
        Ok(resp) => resp,
        Err(err) => {
            tracing::warn!("proxy upstream error for {target_url}: {err}");
            return error_response(StatusCode::BAD_GATEWAY, "upstream request failed");
        }
    };

    let status = upstream.status();
    if !status.is_success() {
        return error_response(
            StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
            "upstream returned an error",
        );
    }

    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    if is_manifest {
        let bytes = match upstream.bytes().await {
            Ok(b) => b,
            Err(_) => return error_response(StatusCode::BAD_GATEWAY, "manifest read failed"),
        };
        let text = String::from_utf8_lossy(&bytes);
        let base = proxy_base(&session_id);
        let rewritten = match session.kind {
            StreamKind::Dash => rewrite_mpd(&text, &target_url, &base),
            StreamKind::Hls => rewrite_m3u8(&text, &target_url, &base),
            StreamKind::File => unreachable!(),
        };
        let mime = if session.kind == StreamKind::Dash {
            "application/dash+xml"
        } else {
            "application/vnd.apple.mpegurl"
        };
        return (
            [(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "no-store")],
            rewritten,
        )
            .into_response();
    }

    // Collect passthrough headers before consuming the body stream.
    let mut passthrough: Vec<(header::HeaderName, header::HeaderValue)> = Vec::new();
    for name in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
        header::ETAG,
        header::LAST_MODIFIED,
    ] {
        if let Some(value) = upstream.headers().get(&name) {
            passthrough.push((name, value.clone()));
        }
    }

    // Stream the upstream body, preserving range/status semantics.
    let mut response = Response::new(Body::from_stream(upstream.bytes_stream().map(|r| {
        r.map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) })
    })));
    *response.status_mut() = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK);

    let resp_headers = response.headers_mut();
    for (name, value) in passthrough {
        resp_headers.insert(name, value);
    }
    if !resp_headers.contains_key(header::CONTENT_TYPE) {
        // Best-effort content type from the upstream URL extension.
        let clean = target_url.split(['?', '#']).next().unwrap_or("");
        let mime = if clean.ends_with(".mp4") || clean.ends_with(".m4v") {
            "video/mp4"
        } else if clean.ends_with(".webm") {
            "video/webm"
        } else if clean.ends_with(".mkv") {
            "video/x-matroska"
        } else if clean.ends_with(".srt") {
            "application/x-subrip"
        } else if clean.ends_with(".vtt") {
            "text/vtt"
        } else {
            "application/octet-stream"
        };
        resp_headers.insert(header::CONTENT_TYPE, mime.parse().unwrap());
    }
    let _ = content_type;
    response
}
