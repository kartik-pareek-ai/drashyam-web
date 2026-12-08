use std::sync::Arc;

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use drashyam::providers::models::{PlaybackSource, ProviderKind, Release, ResolutionIntent};
use drashyam::providers::ReleaseProvider;
use serde::Deserialize;

use crate::api::{parse_provider, provider_unavailable};
use crate::state::{AppState, StreamKind};

#[derive(Debug, Deserialize)]
pub struct StreamsQuery {
    pub id: String,
    pub provider: Option<String>,
    #[serde(default)]
    pub season: usize,
    #[serde(default)]
    pub episode: usize,
}

/// Dispatch `episode_streams` to the right provider client.
async fn episode_streams(
    state: &AppState,
    provider: ProviderKind,
    id: &str,
    season: usize,
    episode: usize,
) -> Result<Vec<Release>, drashyam::providers::models::ProviderError> {
    let service = &state.service;
    match provider {
        ProviderKind::MovieBox => {
            ReleaseProvider::episode_streams(&service.client, id, season, episode).await
        }
        ProviderKind::FourKHdHub => {
            let client = service.fourk_client.as_ref().ok_or_else(|| {
                drashyam::providers::models::ProviderError::Unavailable(
                    "4KHDHub provider is unavailable".to_string(),
                )
            })?;
            ReleaseProvider::episode_streams(client, id, season, episode).await
        }
        ProviderKind::Dramachi => {
            ReleaseProvider::episode_streams(&service.dramachi_client, id, season, episode).await
        }
        ProviderKind::BdixCircleFtp => {
            ReleaseProvider::episode_streams(&service.circleftp_client, id, season, episode).await
        }
        ProviderKind::BdixDhakaFlix => {
            ReleaseProvider::episode_streams(&service.dhakaflix_client, id, season, episode).await
        }
        ProviderKind::Addons => Err(drashyam::providers::models::ProviderError::Unavailable(
            "Addons provider does not expose stream lists".to_string(),
        )),
    }
}

/// GET /api/streams?id=...&provider=moviebox&season=1&episode=2
pub async fn streams(
    State(state): State<Arc<AppState>>,
    Query(query): Query<StreamsQuery>,
) -> Response {
    let provider = match parse_provider(query.provider.as_deref()) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    if !super::valid_subject(provider, &query.id) {
        return axum::http::StatusCode::BAD_REQUEST.into_response();
    }
    match episode_streams(&state, provider, &query.id, query.season, query.episode).await {
        Ok(releases) => Json(releases).into_response(),
        Err(_) => provider_unavailable(),
    }
}

#[derive(Debug, Deserialize)]
pub struct PlayRequest {
    /// The `Release` object the user picked (from /api/streams).
    pub release: Release,
    /// Optional: override which mirror to use (index into release.mirrors).
    #[serde(default)]
    pub mirror_index: Option<usize>,
    /// Subject the release belongs to — required so the backend can verify
    /// the release against a fresh stream list instead of trusting the
    /// client-supplied URL.
    pub subject_id: String,
    #[serde(default)]
    pub season: usize,
    #[serde(default)]
    pub episode: usize,
    #[serde(default)]
    pub siblings: Vec<String>,
    pub captions: Option<bool>,
}

#[derive(Debug, serde::Serialize)]
pub struct PlayResponse {
    pub session_id: String,
    pub kind: StreamKind,
    pub proxy_url: String,
    pub source_label: String,
    pub filename: String,
    /// Absolute Cloudflare Worker URL serving the same stream — video bytes
    /// flow through the Worker (free bandwidth) instead of this server.
    /// Absent when CDN_PROXY_BASE/CDN_PROXY_SECRET are not configured.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cdn_url: Option<String>,
}

/// Resolve a Release into a playable PlaybackSource (per provider rules),
/// register a proxy session, and return the proxy URL for the player.
async fn resolve_playback_source(
    state: &AppState,
    release: &Release,
    mirror_index: Option<usize>,
) -> Result<PlaybackSource, String> {
    match release.provider {
        ProviderKind::FourKHdHub => {
            let client = state
                .service
                .fourk_client
                .as_ref()
                .ok_or("4KHDHub provider is unavailable")?;
            tokio::time::timeout(
                std::time::Duration::from_secs(18),
                client.resolve_release(release, ResolutionIntent::Playback),
            )
            .await
            .map_err(|_| "4KHDHub resolve timed out".to_string())?
            .map_err(|_| "mirror unavailable".to_string())
        }
        ProviderKind::Addons => Err("Addons playback is not supported yet".to_string()),
        _ => {
            let mirror = release
                .mirrors
                .get(mirror_index.unwrap_or(0))
                .ok_or("release has no playable mirrors")?;
            Ok(PlaybackSource {
                provider: release.provider,
                url: mirror.resolver_url.clone(),
                headers: mirror.headers.clone(),
                subtitle: None,
                source_label: mirror.label.clone(),
                max_height: Some(release.resolution_u64()).filter(|&h| h > 0),
            })
        }
    }
}

fn select_release(fresh: Vec<Release>, requested: &Release, index: usize) -> Option<Release> {
    let label = &requested.mirrors.get(index)?.label;
    fresh.into_iter().find(|r| {
        r.provider == requested.provider
            && r.resource_id == requested.resource_id
            && r.filename == requested.filename
            && r.quality == requested.quality
            && r.language == requested.language
            && r.codec == requested.codec
            && r.mirrors.get(index).is_some_and(|m| &m.label == label)
    })
}

/// POST /api/play — body: { "release": {...}, "mirror_index": 0 }
pub async fn play(State(state): State<Arc<AppState>>, Json(body): Json<PlayRequest>) -> Response {
    if !super::web_provider(body.release.provider)
        || !super::valid_subject(body.release.provider, &body.subject_id)
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let fresh = match tokio::time::timeout(
        std::time::Duration::from_secs(20),
        episode_streams(
            &state,
            body.release.provider,
            &body.subject_id,
            body.season,
            body.episode,
        ),
    )
    .await
    {
        Ok(Ok(list)) => list,
        _ => return super::provider_unavailable(),
    };
    let index = body.mirror_index.unwrap_or(0);
    let Some(mut release) = select_release(fresh, &body.release, index) else {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error":"Stream changed. Refresh the stream list."})),
        )
            .into_response();
    };
    if body.mirror_index.is_some() && release.provider == ProviderKind::FourKHdHub {
        release.mirrors = vec![release.mirrors.remove(index)];
    }
    let source = match resolve_playback_source(&state, &release, body.mirror_index).await {
        Ok(s) => s,
        Err(_) => return super::provider_unavailable(),
    };

    // Ensure a User-Agent is always present — some CDNs reject header-less requests.
    let mut headers = source.headers.clone();
    if !headers
        .iter()
        .any(|(n, _)| n.eq_ignore_ascii_case("user-agent"))
    {
        headers.push((
            "User-Agent".to_string(),
            drashyam::net::APP_HTTP_USER_AGENT.to_string(),
        ));
    }

    let session_id = state.create_session(source.url.clone(), headers.clone());

    // Collect provider-verified subtitle hosts so both proxies' `u=` fetches
    // for captions pass their allowlists. Best-effort: failure only means
    // subtitles on exotic hosts won't load.
    let mut subtitle_hosts: Vec<String> = Vec::new();
    if body.captions.unwrap_or(true) && release.provider == ProviderKind::MovieBox {
        if let (Some(resource_id), Some(session)) = (
            release.resource_id.as_deref(),
            state.get_session(&session_id),
        ) {
            let siblings: Vec<_> = body.siblings.into_iter().take(16).collect();
            let result = tokio::time::timeout(
                std::time::Duration::from_secs(8),
                state.service.get_ext_captions(
                    &body.subject_id,
                    resource_id,
                    &siblings,
                    body.season,
                    body.episode,
                ),
            )
            .await;
            if let Ok(Ok(options)) = result {
                for opt in options {
                    if let Some(host) = url::Url::parse(&opt.url)
                        .ok()
                        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
                    {
                        session.allow_host(&host);
                        subtitle_hosts.push(host);
                    }
                }
            }
        }
    }

    let kind = StreamKind::detect(&source.url);
    let cdn_url = crate::cdn::cdn_config().map(|cfg| {
        crate::cdn::cdn_url_for(&cfg, &source.url, &headers, &subtitle_hosts, kind)
    });
    let response = PlayResponse {
        session_id: session_id.clone(),
        kind,
        proxy_url: format!("/api/proxy/{session_id}"),
        source_label: source.source_label,
        filename: release.filename,
        cdn_url,
    };
    Json(response).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn playback_uses_fresh_provider_metadata_and_rejects_missing_mirrors() {
        let fresh: Release = serde_json::from_value(serde_json::json!({
            "provider":"moviebox","filename":"Episode","quality":"720p",
            "resource_id":"r1","mirrors":[{"label":"A","resolver_url":"https://cdn.example/video?fresh",
            "headers":[["User-Agent","provider"]],"direct_file":true}]
        })).unwrap();
        let mut old = fresh.clone();
        old.mirrors[0].resolver_url = "https://cdn.example/video?expired".into();
        old.mirrors[0].headers.clear();
        assert_eq!(
            select_release(vec![fresh.clone()], &old, 0),
            Some(fresh.clone())
        );
        assert!(select_release(vec![fresh.clone()], &old, 1).is_none());
        old.resource_id = None;
        assert!(select_release(vec![fresh], &old, 0).is_none());
    }
}
