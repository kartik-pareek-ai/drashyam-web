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
use url::Url;

use crate::proxy::headers::build_headers;
use crate::proxy::manifest::{rewrite_m3u8, rewrite_mpd};
use crate::ssrf::public_addrs;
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

    // Fetch upstream manually so every redirect hop is re-validated against
    // the SSRF guard — a public URL must not be able to bounce us inward.
    let mut current = target_url.clone();
    let mut upstream = None;
    for _hop in 0..=5 {
        let Some((domain, addrs)) = public_addrs(&current).await else {
            tracing::warn!("proxy blocked unsafe upstream: {current}");
            return error_response(StatusCode::FORBIDDEN, "upstream url not allowed");
        };
        // Pin DNS to the validated addresses so a rebind between check and
        // connect cannot redirect us to an internal IP.
        let client = match domain {
            Some(d) => state.pinned_client(&d, &addrs),
            None => state.http_stream.clone(),
        };

        let upstream_headers = build_headers(&session.headers, &current);
        let mut request = client.get(&current);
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

        let resp = match request.send().await {
            Ok(resp) => resp,
            Err(err) => {
                tracing::warn!("proxy upstream error for {current}: {err}");
                return error_response(StatusCode::BAD_GATEWAY, "upstream request failed");
            }
        };

        if resp.status().is_redirection() {
            let location = resp
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string);
            drop(resp);
            match location.and_then(|loc| {
                Url::parse(&current)
                    .ok()
                    .and_then(|base| base.join(&loc).ok())
                    .map(|u| u.to_string())
            }) {
                Some(next) => {
                    current = next;
                    continue;
                }
                None => {
                    return error_response(StatusCode::BAD_GATEWAY, "bad redirect");
                }
            }
        }

        let status = resp.status();
        if !status.is_success() {
            return error_response(
                StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
                "upstream returned an error",
            );
        }
        upstream = Some(resp);
        break;
    }
    let Some(upstream) = upstream else {
        return error_response(StatusCode::BAD_GATEWAY, "too many redirects");
    };
    let status = upstream.status();

    let content_type = upstream
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    // The session URL itself is authoritative for manifest sessions; `u`
    // overrides can also point at child playlists / nested MPDs, detected by
    // content type or extension.
    let manifest_kind = if is_manifest {
        Some(session.kind)
    } else {
        detect_manifest_kind(&current, &content_type)
    };

    if let Some(kind) = manifest_kind {
        let bytes = match read_capped(upstream, MAX_MANIFEST_BYTES).await {
            Ok(b) => b,
            Err(e) => {
                tracing::warn!("manifest read failed for {current}: {e}");
                return error_response(StatusCode::BAD_GATEWAY, "manifest read failed");
            }
        };
        let text = String::from_utf8_lossy(&bytes);
        let base = proxy_base(&session_id);
        let rewritten = match kind {
            StreamKind::Dash => rewrite_mpd(&text, &current, &base),
            StreamKind::Hls => rewrite_m3u8(&text, &current, &base),
            StreamKind::File => unreachable!(),
        };
        let mime = if kind == StreamKind::Dash {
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

    // Collect passthrough headers before the body stream consumes `upstream`.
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

    // Not a manifest by headers — peek at the first bytes. Child playlists
    // are sometimes served as octet-stream without a playlist extension.
    let mut stream = upstream.bytes_stream();
    let mut held: Vec<bytes::Bytes> = Vec::new();
    let mut prefix: Vec<u8> = Vec::new();
    while prefix.len() < 512 && held.len() < 64 {
        match stream.next().await {
            Some(Ok(chunk)) => {
                let take = (512 - prefix.len()).min(chunk.len());
                prefix.extend_from_slice(&chunk[..take]);
                held.push(chunk);
            }
            Some(Err(_)) => {
                return error_response(StatusCode::BAD_GATEWAY, "upstream stream failed");
            }
            None => break,
        }
    }

    if let Some(kind) = sniff_manifest_kind(&prefix) {
        let mut body: Vec<u8> = Vec::new();
        for chunk in held.drain(..) {
            if body.len() + chunk.len() > MAX_MANIFEST_BYTES {
                return error_response(StatusCode::BAD_GATEWAY, "manifest too large");
            }
            body.extend_from_slice(&chunk);
        }
        loop {
            match stream.next().await {
                Some(Ok(chunk)) => {
                    if body.len() + chunk.len() > MAX_MANIFEST_BYTES {
                        return error_response(StatusCode::BAD_GATEWAY, "manifest too large");
                    }
                    body.extend_from_slice(&chunk);
                }
                Some(Err(_)) => {
                    return error_response(StatusCode::BAD_GATEWAY, "upstream stream failed");
                }
                None => break,
            }
        }
        let text = String::from_utf8_lossy(&body);
        let base = proxy_base(&session_id);
        let rewritten = match kind {
            StreamKind::Dash => rewrite_mpd(&text, &current, &base),
            StreamKind::Hls => rewrite_m3u8(&text, &current, &base),
            StreamKind::File => unreachable!(),
        };
        let mime = if kind == StreamKind::Dash {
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

    // Stream the upstream body (peeked chunks first), preserving
    // range/status semantics.
    let body_stream = futures_util::stream::iter(
        held.into_iter().map(Ok::<bytes::Bytes, reqwest::Error>),
    )
    .chain(stream);
    let mut response = Response::new(Body::from_stream(body_stream.map(|r| {
        r.map_err(|e| -> Box<dyn std::error::Error + Send + Sync> { Box::new(e) })
    })));
    *response.status_mut() = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::OK);

    let resp_headers = response.headers_mut();
    for (name, value) in passthrough {
        resp_headers.insert(name, value);
    }
    if !resp_headers.contains_key(header::CONTENT_TYPE) {
        // Best-effort content type from the upstream URL extension.
        let clean = current.split(['?', '#']).next().unwrap_or("");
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

    // Never let active content execute on the application origin: downgrade
    // markup-ish types to opaque downloads.
    let served_ct = resp_headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();
    const ACTIVE_TYPES: [&str; 7] = [
        "text/html",
        "application/xhtml",
        "image/svg",
        "text/xml",
        "application/xml",
        "text/javascript",
        "application/javascript",
    ];
    if ACTIVE_TYPES.iter().any(|t| served_ct.starts_with(t)) || served_ct.ends_with("+xml") {
        resp_headers.insert(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("application/octet-stream"),
        );
    }
    // Extra containment if a browser ever renders the response directly.
    resp_headers.insert(
        header::HeaderName::from_static("content-security-policy"),
        header::HeaderValue::from_static("sandbox"),
    );
    response
}

const MAX_MANIFEST_BYTES: usize = 8 * 1024 * 1024;

/// Read an upstream response body fully, bounded by `cap`.
async fn read_capped(upstream: reqwest::Response, cap: usize) -> Result<Vec<u8>, &'static str> {
    let mut body = Vec::new();
    let mut stream = upstream.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "upstream stream failed")?;
        if body.len() + chunk.len() > cap {
            return Err("response exceeds size cap");
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// Detect a manifest from the response content type or URL extension.
fn detect_manifest_kind(url: &str, content_type: &str) -> Option<StreamKind> {
    let ct = content_type.to_ascii_lowercase();
    let clean = url.split(['?', '#']).next().unwrap_or("").to_ascii_lowercase();
    if ct.contains("dash+xml") || clean.ends_with(".mpd") {
        return Some(StreamKind::Dash);
    }
    if ct.contains("mpegurl") || clean.ends_with(".m3u8") {
        return Some(StreamKind::Hls);
    }
    None
}

/// Sniff the first bytes of a body for playlist signatures.
fn sniff_manifest_kind(prefix: &[u8]) -> Option<StreamKind> {
    if prefix.windows(7).any(|w| w == b"#EXTM3U") {
        return Some(StreamKind::Hls);
    }
    if prefix.windows(4).any(|w| w == b"<MPD") {
        return Some(StreamKind::Dash);
    }
    None
}
