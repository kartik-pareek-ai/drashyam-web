mod api;
mod cdn;
mod middleware;
mod proxy;
mod ssrf;
mod state;

use std::net::SocketAddr;
use std::sync::Arc;

use axum::{
    http::{header, Method},
    middleware as axum_middleware,
    routing::{get, post},
    Json, Router,
};
use tower_http::cors::{AllowOrigin, CorsLayer};
use tower_http::services::ServeDir;

use crate::state::AppState;

async fn health(
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<SocketAddr>,
    headers: axum::http::HeaderMap,
) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "ok": true,
        "service": "drashyam-web",
        "client_ip": middleware::client_ip(&headers, addr.ip()).to_string(),
        "peer_ip": addr.ip().to_string(),
        "xff": headers
            .get(axum::http::header::HeaderName::from_static("x-forwarded-for"))
            .and_then(|v| v.to_str().ok()),
    }))
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "drashyam_web=info,tower_http=info".into()),
        )
        .init();
    let _ = drashyam::logging::init();

    let host = std::env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port: u16 = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8080);
    let bind_addr = format!("{host}:{port}");

    let state = Arc::new(AppState::new());
    let rate_limiter = middleware::RateLimiter::default();

    // CORS: only local dev origins plus an explicit allowlist from
    // CORS_ORIGINS — the API must not be callable from arbitrary websites.
    let extra_origins: Vec<String> = std::env::var("CORS_ORIGINS")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |origin, _| {
            let Ok(s) = origin.to_str() else {
                return false;
            };
            s.starts_with("http://localhost:")
                || s.starts_with("http://127.0.0.1:")
                || s == "http://localhost"
                || s == "http://127.0.0.1"
                || extra_origins.iter().any(|o| o == s)
        }))
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            header::RANGE,
            header::IF_RANGE,
        ]);

    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/providers", get(api::providers::providers))
        .route("/api/search", get(api::search::search))
        .route("/api/suggest", get(api::search::suggest))
        .route("/api/details", get(api::details::details))
        .route("/api/homepage", get(api::details::homepage))
        .route("/api/resolutions", get(api::details::resolutions))
        .route("/api/streams", get(api::streams::streams))
        .route("/api/play", post(api::streams::play))
        .route("/api/subtitles", get(api::subtitles::subtitles))
        .route("/api/poster", get(api::poster::poster))
        .route("/api/proxy/{session}", get(proxy::handler::proxy_handler))
        .fallback_service(ServeDir::new(
            std::env::var("WEB_DIST").unwrap_or_else(|_| "../frontend/out".to_string()),
        ))
        .layer(axum_middleware::from_fn_with_state(
            rate_limiter,
            middleware::rate_limit,
        ))
        .layer(cors)
        .layer(axum_middleware::from_fn(middleware::security_headers))
        .with_state(state);

    let listener = match tokio::net::TcpListener::bind(&bind_addr).await {
        Ok(l) => l,
        Err(e) => {
            eprintln!("failed to bind {bind_addr}: {e}");
            std::process::exit(1);
        }
    };

    tracing::info!("drashyam-web backend listening on http://{bind_addr}");
    if let Err(e) = axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    {
        eprintln!("server error: {e}");
        std::process::exit(1);
    }
}
