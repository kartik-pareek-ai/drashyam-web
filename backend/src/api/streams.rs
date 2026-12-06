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

use crate::api::{parse_provider, provider_error};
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
    match episode_streams(&state, provider, &query.id, query.season, query.episode).await {
        Ok(releases) => Json(releases).into_response(),
        Err(err) => provider_error(err),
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
}

#[derive(Debug, serde::Serialize)]
pub struct PlayResponse {
    pub session_id: String,
    pub kind: StreamKind,
    pub proxy_url: String,
    pub source_label: String,
    pub filename: String,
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
            .map_err(|e| e.to_string())
        }
        ProviderKind::Addons => Err("Addons playback is not supported yet".to_string()),
        _ => {
            let mirror = release
                .mirrors
                .get(mirror_index.unwrap_or(0))
                .or_else(|| release.mirrors.first())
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

/// scheme://host + path, ignoring the query — signed URLs rotate their
/// signatures between calls but the resource path stays stable.
fn url_origin_path(raw: &str) -> String {
    let clean = raw.split(['?', '#']).next().unwrap_or(raw);
    match url::Url::parse(clean) {
        Ok(u) => format!(
            "{}://{}{}",
            u.scheme(),
            u.host_str().unwrap_or(""),
            u.path()
        ),
        Err(_) => clean.to_string(),
    }
}

/// Providers whose playback URL comes from a server-side resolver already
/// (4KHDub resolve, Addons unsupported) don't need release verification.
fn needs_release_check(provider: ProviderKind) -> bool {
    !matches!(provider, ProviderKind::FourKHdHub | ProviderKind::Addons)
}

/// Re-fetch the subject's stream list and confirm the resolved URL really is
/// one of its mirrors. Without this, /api/play would let anyone register a
/// proxy session for an arbitrary public URL — an open relay.
async fn verify_release(
    state: &AppState,
    release: &Release,
    subject_id: &str,
    season: usize,
    episode: usize,
    source_url: &str,
) -> Result<(), String> {
    if !needs_release_check(release.provider) {
        return Ok(());
    }
    let fresh = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        episode_streams(state, release.provider, subject_id, season, episode),
    )
    .await
    .map_err(|_| "stream verification timed out".to_string())?
    .map_err(|e| format!("stream verification failed: {e}"))?;

    let target = url_origin_path(source_url);
    let found = fresh.iter().any(|r| {
        let resource_matches = match (&r.resource_id, &release.resource_id) {
            (Some(a), Some(b)) => a == b,
            _ => true,
        };
        resource_matches
            && r.mirrors
                .iter()
                .any(|m| url_origin_path(&m.resolver_url) == target)
    });
    if found {
        Ok(())
    } else {
        Err("release URL not recognised for this title".to_string())
    }
}

/// POST /api/play — body: { "release": {...}, "mirror_index": 0 }
pub async fn play(
    State(state): State<Arc<AppState>>,
    Json(body): Json<PlayRequest>,
) -> Response {
    let source = match resolve_playback_source(&state, &body.release, body.mirror_index).await {
        Ok(s) => s,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response()
        }
    };

    if let Err(msg) = verify_release(
        &state,
        &body.release,
        &body.subject_id,
        body.season,
        body.episode,
        &source.url,
    )
    .await
    {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }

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

    let session_id = state.create_session(source.url.clone(), headers);

    // Register provider-verified subtitle hosts so the player's `u=` fetches
    // for captions pass the session allowlist. Best-effort: failure only
    // means subtitles on exotic hosts won't load.
    if body.release.provider == ProviderKind::MovieBox {
        if let (Some(resource_id), Some(session)) = (
            body.release.resource_id.as_deref(),
            state.get_session(&session_id),
        ) {
        let siblings = body.siblings.clone();
        let subject = body.subject_id.clone();
        let rid = resource_id.to_string();
        let season = body.season;
        let episode = body.episode;
        let state2 = state.clone();
        tokio::spawn(async move {
            let result = tokio::time::timeout(
                std::time::Duration::from_secs(8),
                state2.service.get_ext_captions(
                    &subject,
                    &rid,
                    &siblings,
                    season,
                    episode,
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
                    }
                }
            }
        });
        }
    }

    let kind = StreamKind::detect(&source.url);
    let response = PlayResponse {
        session_id: session_id.clone(),
        kind,
        proxy_url: format!("/api/proxy/{session_id}"),
        source_label: source.source_label,
        filename: body.release.filename,
    };
    Json(response).into_response()
}
