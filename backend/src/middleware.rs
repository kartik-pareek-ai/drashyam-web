//! HTTP middleware: security headers and a per-IP fixed-window rate limit.
//!
//! The rate limiter is deliberately simple (in-memory, per process): this is a
//! single-user local app, so it exists to blunt scripted abuse and accidental
//! request storms — not to be a distributed defence. Proxy traffic gets a
//! larger budget because DASH/HLS playback legitimately issues many segment
//! requests per minute.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::{
    body::Body,
    extract::{ConnectInfo, State},
    http::{header, HeaderValue, Request, Response, StatusCode},
    middleware::Next,
    response::IntoResponse,
};

const WINDOW: Duration = Duration::from_secs(60);
/// Periodic sweep so the map cannot grow without bound.
const SWEEP_EVERY: usize = 4096;

struct Bucket {
    count: u32,
    reset_at: Instant,
}

#[derive(Clone, Default)]
pub struct RateLimiter {
    // Keyed by (ip, traffic class) so proxy and API budgets stay independent.
    inner: Arc<Mutex<HashMap<(IpAddr, u8), Bucket>>>,
    hits: Arc<std::sync::atomic::AtomicUsize>,
}

impl RateLimiter {
    fn allow(&self, ip: IpAddr, class: u8, limit: u32) -> bool {
        let mut map = self.inner.lock().unwrap();
        let n = self.hits.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if n % SWEEP_EVERY == 0 {
            let now = Instant::now();
            map.retain(|_, b| b.reset_at > now);
        }
        let bucket = map.entry((ip, class)).or_insert_with(|| Bucket {
            count: 0,
            reset_at: Instant::now() + WINDOW,
        });
        if Instant::now() >= bucket.reset_at {
            bucket.count = 0;
            bucket.reset_at = Instant::now() + WINDOW;
        }
        bucket.count += 1;
        bucket.count <= limit
    }
}

/// Traffic class + per-minute limit. Proxy traffic gets a larger budget
/// because DASH/HLS playback legitimately issues many segment requests.
fn class_and_limit(path: &str) -> (u8, u32) {
    if path.starts_with("/api/proxy/") {
        (1, 1200)
    } else if path.starts_with("/api/") {
        (2, 240)
    } else {
        // Static frontend assets served by the fallback.
        (0, 1200)
    }
}

/// Per-IP fixed-window limiter keyed on the TCP peer address.
pub async fn rate_limit(
    State(limiter): State<RateLimiter>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    req: Request<Body>,
    next: Next,
) -> Response<Body> {
    let (class, limit) = class_and_limit(req.uri().path());
    if !limiter.allow(addr.ip(), class, limit) {
        let mut res = (StatusCode::TOO_MANY_REQUESTS, "rate limit exceeded").into_response();
        res.headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
        return res;
    }
    next.run(req).await
}

/// Baseline hardening headers on every response.
pub async fn security_headers(req: Request<Body>, next: Next) -> Response<Body> {
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::HeaderName::from_static("permissions-policy"),
        HeaderValue::from_static("camera=(), microphone=(), geolocation=()"),
    );
    res
}
