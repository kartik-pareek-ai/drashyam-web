use std::sync::Arc;

use axum::{extract::State, Json};
use drashyam::providers::models::ProviderKind;
use serde::Serialize;

use crate::state::AppState;

#[derive(Debug, Serialize)]
pub struct ProviderInfo {
    pub kind: ProviderKind,
    pub label: String,
    pub capabilities: drashyam::providers::ProviderCapabilities,
}

/// GET /api/providers — enabled providers with capabilities.
pub async fn providers(State(state): State<Arc<AppState>>) -> Json<Vec<ProviderInfo>> {
    let list = ProviderKind::ENABLED
        .iter()
        .filter(|kind| super::web_provider(**kind))
        .map(|kind| ProviderInfo {
            kind: *kind,
            label: kind.label().to_string(),
            capabilities: state.service.capabilities(*kind),
        })
        .collect();
    Json(list)
}
