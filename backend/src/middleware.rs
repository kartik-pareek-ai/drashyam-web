//! HTTP middleware: security headers and a per-IP fixed-window rate limit.
//!
//! The rate limiter is deliberately simple (in-memory, per process): this is a
//! single-user local app, so it exists to blunt scripted abuse and accidental
//! request storms — not to be a distributed defence. Proxy traffic gets a
//! larger budget because DASH/HLS playback legitimately issues many segment
//! requests per minute.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};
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
fn class_and_limit(path: &str, query: Option<&str>) -> (u8, u32) {
    if path.starts_with("/api/proxy/") {
        if query.is_some_and(|q| url::form_urlencoded::parse(q.as_bytes()).any(|(k, _)| k == "dl"))
        {
            return (3, 12);
        }
        (1, 1200)
    } else if path.starts_with("/api/") {
        (2, 240)
    } else {
        // Static frontend assets served by the fallback.
        (0, 1200)
    }
}

static TRUST_PROXY: OnceLock<bool> = OnceLock::new();

fn trust_proxy() -> bool {
    *TRUST_PROXY.get_or_init(|| {
        std::env::var("DRASHYAM_TRUST_PROXY")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
    })
}

static TRUSTED_PROXIES: OnceLock<Option<Vec<IpAddr>>> = OnceLock::new();

fn trusted_proxies() -> &'static Option<Vec<IpAddr>> {
    TRUSTED_PROXIES.get_or_init(|| {
        std::env::var("DRASHYAM_TRUSTED_PROXIES")
            .ok()
            .map(|v| {
                v.split(',')
                    .filter_map(|s| s.trim().parse::<IpAddr>().ok())
                    .collect()
            })
            .filter(|v: &Vec<IpAddr>| !v.is_empty())
    })
}

fn is_private_peer(peer: IpAddr) -> bool {
    match peer {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

pub fn client_ip(headers: &axum::http::HeaderMap, peer: IpAddr) -> IpAddr {
    let allowed = match trusted_proxies() {
        Some(list) => list.contains(&peer),
        None => is_private_peer(peer),
    };
    if trust_proxy() && allowed {
        let xff = header::HeaderName::from_static("x-forwarded-for");
        if let Some(xff) = headers.get(xff).and_then(|v| v.to_str().ok()) {
            let ips: Vec<IpAddr> = xff
                .split(',')
                .filter_map(|s| s.trim().parse::<IpAddr>().ok())
                .collect();
            // Production chain: [client-spoofable prefix..., real client,
            // edge proxy, internal hops]. Trailing private/reserved entries
            // are infrastructure appended by our proxies — drop them, then
            // the client is the entry before the last public one (the edge
            // proxy itself). Taking the raw last entry keys every request to
            // a different internal hop and disables the limiter.
            let mut end = ips.len();
            while end > 0 && crate::ssrf::is_blocked_ip(&ips[end - 1]) {
                end -= 1;
            }
            let public = &ips[..end];
            let client = match public.len() {
                0 => None,
                1 => Some(public[0]),
                _ => Some(public[public.len() - 2]),
            };
            if let Some(ip) = client {
                return ip;
            }
        }
    }
    peer
}

/// Per-IP fixed-window limiter keyed on the client address.
pub async fn rate_limit(
    State(limiter): State<RateLimiter>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    req: Request<Body>,
    next: Next,
) -> Response<Body> {
    let ip = client_ip(req.headers(), addr.ip());
    let (class, limit) = class_and_limit(req.uri().path(), req.uri().query());
    if !limiter.allow(ip, class, limit) {
        let mut res = (StatusCode::TOO_MANY_REQUESTS, "rate limit exceeded").into_response();
        res.headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
        return res;
    }
    next.run(req).await
}

/// Baseline hardening headers on every response.
pub async fn security_headers(req: Request<Body>, next: Next) -> Response<Body> {
    let proxy = req.uri().path().starts_with("/api/proxy/");
    let mut res = next.run(req).await;
    if proxy {
        res.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("sandbox"),
        );
    }
    let headers = res.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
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

#[cfg(test)]
mod tests {
    use super::*;

    fn headers_with(xff: &str) -> axum::http::HeaderMap {
        let mut h = axum::http::HeaderMap::new();
        h.insert(
            header::HeaderName::from_static("x-forwarded-for"),
            HeaderValue::from_str(xff).unwrap(),
        );
        h
    }

    #[test]
    fn client_ip_skips_spoofed_prefix_and_internal_hops() {
        std::env::set_var("DRASHYAM_TRUST_PROXY", "1");
        // Mirrors the observed production chain: spoofable prefix, real
        // client, edge proxy, private internal hop.
        let h = headers_with("6.6.6.6, 1.1.1.1, 47.247.180.98, 172.71.9.9, 10.28.62.74");
        assert_eq!(
            client_ip(&h, "127.0.0.1".parse().unwrap()).to_string(),
            "47.247.180.98"
        );
    }

    #[test]
    fn client_ip_uses_single_public_entry() {
        std::env::set_var("DRASHYAM_TRUST_PROXY", "1");
        let h = headers_with("8.8.8.8, 10.0.0.1");
        assert_eq!(
            client_ip(&h, "127.0.0.1".parse().unwrap()).to_string(),
            "8.8.8.8"
        );
    }
}
