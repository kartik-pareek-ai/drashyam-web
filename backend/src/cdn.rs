// Stateless CDN-proxy sessions for the Cloudflare Worker at /v/{session}.
//
// The Worker cannot call the MovieBox API (its egress is blocked), so this
// backend mints the same signed session tokens the Worker verifies: the
// payload is base64url(JSON) + "." + base64url(HMAC-SHA256(secret, JSON)).
// Must stay byte-compatible with worker/src/sessions.ts.

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hmac::{Hmac, Mac};
use serde::Serialize;
use sha2::Sha256;

use crate::state::StreamKind;

const SESSION_TTL_SECONDS: u64 = 6 * 3600;

#[derive(Serialize)]
struct CdnPayload<'a> {
    u: &'a str,
    h: &'a [(String, String)],
    hosts: Vec<String>,
    k: &'static str,
    e: u64,
}

fn kind_str(kind: StreamKind) -> &'static str {
    match kind {
        StreamKind::File => "file",
        StreamKind::Dash => "dash",
        StreamKind::Hls => "hls",
    }
}

fn url_host(raw: &str) -> Option<String> {
    url::Url::parse(raw)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
}

/// Mint a Worker-verifiable session id for `url` + `headers`.
/// `extra_hosts` are additional hosts allowed for `u=` overrides
/// (provider-verified subtitle hosts).
pub fn create_cdn_session(
    secret: &str,
    url: &str,
    headers: &[(String, String)],
    extra_hosts: &[String],
    kind: StreamKind,
) -> String {
    let mut hosts: Vec<String> = Vec::new();
    let mut push = |h: String| {
        if hosts.len() < 128 && !hosts.contains(&h) {
            hosts.push(h);
        }
    };
    if let Some(h) = url_host(url) {
        push(h);
    }
    for h in extra_hosts {
        push(h.to_ascii_lowercase());
    }

    let payload = CdnPayload {
        u: url,
        h: headers,
        hosts,
        k: kind_str(kind),
        e: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
            + SESSION_TTL_SECONDS,
    };
    let json = serde_json::to_string(&payload).expect("cdn payload serializes");

    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret.as_bytes())
        .expect("hmac accepts any key length");
    mac.update(json.as_bytes());
    let sig = mac.finalize().into_bytes();

    format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(json.as_bytes()),
        URL_SAFE_NO_PAD.encode(sig)
    )
}

/// CDN proxy base URL (e.g. https://drishyam-api.<sub>.workers.dev) and the
/// shared session secret. Both come from env; unset => feature disabled.
pub struct CdnConfig {
    pub base: String,
    pub secret: String,
}

pub fn cdn_config() -> Option<CdnConfig> {
    let base = std::env::var("CDN_PROXY_BASE").ok()?;
    let secret = std::env::var("CDN_PROXY_SECRET").ok()?;
    if base.trim().is_empty() || secret.is_empty() {
        return None;
    }
    Some(CdnConfig {
        base: base.trim_end_matches('/').to_string(),
        secret,
    })
}

/// Build the absolute Worker URL for a play session, if configured.
pub fn cdn_url_for(
    cfg: &CdnConfig,
    url: &str,
    headers: &[(String, String)],
    extra_hosts: &[String],
    kind: StreamKind,
) -> String {
    let session = create_cdn_session(&cfg.secret, url, headers, extra_hosts, kind);
    format!("{}/v/{}", cfg.base, session)
}
