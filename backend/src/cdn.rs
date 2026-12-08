// Stateless CDN-proxy sessions for the Cloudflare Worker at /v/{session}.
//
// The Worker cannot call the MovieBox API (its egress is blocked), so this
// backend mints the same session tokens the Worker decrypts: the payload is
// JSON encrypted with AES-256-GCM (key = SHA-256(secret), random 96-bit nonce)
// and formatted as "v2.<b64u(iv)>.<b64u(ciphertext)>". Encryption — not just
// signing — because the payload carries the upstream URL and playback headers
// and the token travels inside the watch-page URL.
// Must stay byte-compatible with worker/src/sessions.ts.

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Key, Nonce,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};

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

    let key_bytes = Sha256::digest(secret.as_bytes());
    let cipher = Aes256Gcm::new(Key::<Aes256Gcm>::from_slice(&key_bytes));
    // uuid v4 is already a dependency; its 122 random bits cover the 96-bit
    // nonce with negligible collision risk at our volume.
    let nonce_bytes = uuid::Uuid::new_v4().into_bytes();
    let nonce = Nonce::from_slice(&nonce_bytes[..12]);
    let ct = cipher
        .encrypt(nonce, json.as_bytes())
        .expect("aes-gcm encryption cannot fail");

    format!(
        "v2.{}.{}",
        URL_SAFE_NO_PAD.encode(&nonce_bytes[..12]),
        URL_SAFE_NO_PAD.encode(ct)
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
