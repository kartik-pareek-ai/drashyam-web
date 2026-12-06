use std::sync::Arc;

use axum::{
    extract::{Query, State},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;

use crate::api::{parse_provider, provider_unavailable};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct SearchQuery {
    pub q: String,
    pub provider: Option<String>,
    #[serde(default = "default_page")]
    pub page: usize,
}

fn default_page() -> usize {
    1
}

/// GET /api/search?q=...&provider=moviebox&page=1
pub async fn search(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SearchQuery>,
) -> Response {
    let provider = match parse_provider(query.provider.as_deref()) {
        Ok(p) => p,
        Err(resp) => return resp,
    };
    match state
        .service
        .search_typed(provider, &query.q, query.page.max(1))
        .await
    {
        Ok(items) => Json(items).into_response(),
        Err(_) => provider_unavailable(),
    }
}

#[derive(Debug, Deserialize)]
pub struct SuggestQuery {
    pub q: String,
}

/// GET /api/suggest?q=...
pub async fn suggest(
    State(state): State<Arc<AppState>>,
    Query(query): Query<SuggestQuery>,
) -> Response {
    match state.service.suggest(&query.q).await {
        Ok(suggestions) => Json(suggestions).into_response(),
        Err(_) => crate::api::provider_unavailable(),
    }
}
