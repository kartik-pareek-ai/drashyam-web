use std::sync::Arc;

use axum::{
    extract::{Query, State},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct SubtitlesQuery {
    /// MovieBox subject id.
    pub subject: String,
    /// Resource id of the chosen release (Release.resource_id).
    pub resource: String,
    /// Comma-separated sibling subject ids (dubs) for caption fallback.
    #[serde(default)]
    pub siblings: Option<String>,
    #[serde(default)]
    pub season: usize,
    #[serde(default)]
    pub episode: usize,
}

/// GET /api/subtitles?subject=..&resource=..&siblings=a,b&season=1&episode=2
pub async fn subtitles(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SubtitlesQuery>,
) -> Response {
    let siblings: Vec<String> = query
        .siblings
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    match state
        .service
        .get_ext_captions(
            &query.subject,
            &query.resource,
            &siblings,
            query.season,
            query.episode,
        )
        .await
    {
        Ok(options) => Json(options).into_response(),
        Err(err) => (
            axum::http::StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}
