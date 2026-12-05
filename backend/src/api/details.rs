use std::sync::Arc;

use axum::{
    extract::{Query, State},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

use crate::api::{parse_provider, provider_error};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct DetailsQuery {
    pub id: String,
    pub provider: Option<String>,
}

/// GET /api/details?id=...&provider=moviebox
pub async fn details(
    State(state): State<Arc<AppState>>,
    Query(query): Query<DetailsQuery>,
) -> Response {
    let provider = match parse_provider(query.provider.as_deref()) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match state.service.details_typed(provider, &query.id).await {
        Ok(details) => Json(details).into_response(),
        Err(err) => provider_error(err),
    }
}

#[derive(Debug, Deserialize)]
pub struct HomepageQuery {
    #[serde(default = "default_tab")]
    pub tab: String,
    #[serde(default = "default_page")]
    pub page: usize,
}

fn default_tab() -> String {
    "0".to_string()
}
fn default_page() -> usize {
    1
}

/// GET /api/homepage?tab=0&page=1
/// Returns `{ "items": [...], "metrics": { id: BrowseMetrics } }`.
pub async fn homepage(
    State(state): State<Arc<AppState>>,
    Query(query): Query<HomepageQuery>,
) -> Response {
    match state.service.homepage(&query.tab, query.page.max(1)).await {
        Ok((items, metrics)) => Json(serde_json::json!({
            "items": items,
            "metrics": metrics,
        }))
        .into_response(),
        Err(err) => (
            axum::http::StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct ResolutionsQuery {
    pub id: String,
}

/// GET /api/resolutions?id=...
pub async fn resolutions(
    State(state): State<Arc<AppState>>,
    Query(query): Query<ResolutionsQuery>,
) -> Response {
    match state.service.fetch_collection_resolutions(&query.id).await {
        Ok(resolutions) => Json(resolutions).into_response(),
        Err(err) => (
            axum::http::StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}
