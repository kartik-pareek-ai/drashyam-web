use std::sync::Arc;

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use drashyam::history::WatchHistoryItem;
use serde::Deserialize;

use crate::state::AppState;

/// GET /api/history — most recent first.
pub async fn list(State(state): State<Arc<AppState>>) -> Response {
    let history = state.history.lock().unwrap();
    let mut items = history.recent.clone();
    items.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    Json(items).into_response()
}

#[derive(Debug, Deserialize)]
pub struct ProgressRequest {
    pub provider: String,
    pub subject_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub stype: i64,
    pub release_year: String,
    pub season: usize,
    pub episode: usize,
    pub progress_seconds: u64,
    pub duration_seconds: Option<u64>,
    pub completed: bool,
}

fn item_from(req: &ProgressRequest) -> WatchHistoryItem {
    WatchHistoryItem {
        provider: req.provider.clone(),
        subject_id: req.subject_id.clone(),
        title: req.title.clone(),
        cover_url: req.cover_url.clone(),
        stype: req.stype,
        release_year: req.release_year.clone(),
        season: req.season,
        episode: req.episode,
        timestamp: 0,
        duration_seconds: req.duration_seconds,
        progress_seconds: req.progress_seconds,
        completed: req.completed,
        stream_filename: None,
    }
}

/// POST /api/history/progress — update playback progress.
pub async fn progress(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ProgressRequest>,
) -> Response {
    let mut history = state.history.lock().unwrap();
    history.update_progress(
        item_from(&body),
        body.progress_seconds,
        body.duration_seconds,
        body.completed,
    );
    Json(serde_json::json!({ "ok": true })).into_response()
}

/// POST /api/history/watched — mark an item fully watched.
pub async fn mark_watched(
    State(state): State<Arc<AppState>>,
    Json(body): Json<ProgressRequest>,
) -> Response {
    let mut history = state.history.lock().unwrap();
    history.mark_watched(item_from(&body));
    Json(serde_json::json!({ "ok": true })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct RemoveQuery {
    pub provider: String,
    pub subject_id: String,
    #[serde(default)]
    pub season: usize,
    #[serde(default)]
    pub episode: usize,
}

/// DELETE /api/history?provider=..&subject_id=..&season=..&episode=..
pub async fn remove(
    State(state): State<Arc<AppState>>,
    Query(query): Query<RemoveQuery>,
) -> Response {
    let mut history = state.history.lock().unwrap();
    history.remove(&query.provider, &query.subject_id, query.season, query.episode);
    Json(serde_json::json!({ "ok": true })).into_response()
}

/// DELETE /api/history/all — clear all history.
pub async fn clear(State(state): State<Arc<AppState>>) -> Response {
    let mut history = state.history.lock().unwrap();
    history.clear();
    Json(serde_json::json!({ "ok": true })).into_response()
}

/// GET /api/history/progress?provider=&subject_id=&season=&episode=&title=
/// Look up resume position for an item.
#[derive(Debug, Deserialize)]
pub struct LookupQuery {
    pub provider: String,
    pub subject_id: String,
    #[serde(default)]
    pub season: usize,
    #[serde(default)]
    pub episode: usize,
    pub title: Option<String>,
}

pub async fn lookup(
    State(state): State<Arc<AppState>>,
    Query(query): Query<LookupQuery>,
) -> Response {
    let history = state.history.lock().unwrap();
    let item = history.get_item(
        &query.provider,
        &query.subject_id,
        query.season,
        query.episode,
        query.title.as_deref(),
    );
    match item {
        Some(i) => Json(serde_json::json!({
            "progress_seconds": i.progress_seconds,
            "duration_seconds": i.duration_seconds,
            "completed": i.completed,
            "stream_filename": i.stream_filename,
        }))
        .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
