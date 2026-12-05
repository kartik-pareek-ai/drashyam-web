use std::sync::Arc;

use axum::{
    extract::{Query, State},
    response::{IntoResponse, Response},
    Json,
};
use drashyam::favorites::FavoriteItem;
use drashyam::models::SubjectIdentity;
use serde::Deserialize;

use crate::state::AppState;

/// GET /api/favorites
pub async fn list(State(state): State<Arc<AppState>>) -> Response {
    let favorites = state.favorites.lock().unwrap();
    let mut items = favorites.items.clone();
    items.sort_by(|a, b| b.added_at.cmp(&a.added_at));
    Json(items).into_response()
}

#[derive(Debug, Deserialize)]
pub struct FavoriteRequest {
    pub provider: String,
    pub subject_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub stype: i64,
    pub release_year: String,
}

/// POST /api/favorites/toggle — add or remove; returns { "favorited": bool }.
pub async fn toggle(
    State(state): State<Arc<AppState>>,
    Json(body): Json<FavoriteRequest>,
) -> Response {
    let item = FavoriteItem {
        provider: body.provider.clone(),
        subject_id: body.subject_id.clone(),
        title: body.title.clone(),
        cover_url: body.cover_url.clone(),
        stype: body.stype,
        release_year: body.release_year.clone(),
        added_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    };
    let mut favorites = state.favorites.lock().unwrap();
    let favorited = favorites.toggle(item);
    Json(serde_json::json!({ "favorited": favorited })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct FavoriteQuery {
    pub provider: String,
    pub subject_id: String,
    pub title: String,
    pub stype: i64,
    pub release_year: String,
}

/// DELETE /api/favorites?provider=..&subject_id=..&title=..&stype=..&release_year=..
pub async fn remove(
    State(state): State<Arc<AppState>>,
    Query(query): Query<FavoriteQuery>,
) -> Response {
    let identity = SubjectIdentity {
        provider: &query.provider,
        subject_id: &query.subject_id,
        title: &query.title,
        stype: query.stype,
        release_year: &query.release_year,
    };
    let mut favorites = state.favorites.lock().unwrap();
    favorites.remove(&identity);
    Json(serde_json::json!({ "ok": true })).into_response()
}
