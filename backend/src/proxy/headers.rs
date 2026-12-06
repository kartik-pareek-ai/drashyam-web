//! Header injection helpers for the HTTP stream proxy.
//!
//! Mirrors DRASHYAM's `proxy::should_forward_header` / `extract_host_authority`
//! logic (those are `pub(crate)` upstream, so the tiny helpers are re-implemented
//! here): stored headers are forwarded in full only when the target host
//! matches the session URL's host — the host the credentials were issued for.
//! The `Referer` header is just another stored header; providers routinely set
//! it to a unrelated domain while the real auth cookie targets the CDN host.
//! Other hosts get only `User-Agent` and `Referer`.

/// Extract `host[:port]` authority from an http(s) URL (no scheme).
fn host_authority(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    match parsed.port() {
        Some(port) => Some(format!("{host}:{port}")),
        None => Some(host.to_ascii_lowercase()),
    }
}

/// Full origin (scheme + host + port) — used only to detect cleartext targets.
fn origin(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let host = parsed.host_str()?;
    let port = parsed.port_or_known_default()?;
    Some(format!("{}://{}:{}", parsed.scheme(), host.to_ascii_lowercase(), port))
}

fn is_hop_by_hop(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "host"
            | "content-length"
            | "transfer-encoding"
            | "connection"
            | "keep-alive"
            | "upgrade"
            | "te"
            | "trailer"
            | "proxy-authorization"
            | "proxy-authenticate"
    )
}

/// Build the header set to attach to an upstream request for `target_url`,
/// given the headers stored on a proxy session and the session's own URL.
pub fn build_headers(
    stored: &[(String, String)],
    target_url: &str,
    session_url: &str,
) -> Vec<(String, String)> {
    // Credentials go only to the host they were issued for (the session URL's
    // host), matching DRASHYAM's `forward_all_headers` rule.
    let same_host = host_authority(target_url).is_some()
        && host_authority(target_url) == host_authority(session_url);
    // Cleartext targets never receive credentials, even on a same-host
    // match (an HTTPS->HTTP redirect must not leak cookies).
    let insecure = origin(target_url).as_deref().is_some_and(|o| o.starts_with("http://"));

    stored
        .iter()
        .filter(|(name, _)| {
            if is_hop_by_hop(name) {
                return false;
            }
            let lower = name.to_ascii_lowercase();
            if insecure {
                // Cleartext targets get only the innocuous headers — any
                // stored credential (Cookie, Authorization, X-Api-Key, ...)
                // must never cross the wire unencrypted.
                return lower == "user-agent" || lower == "referer";
            }
            same_host || lower == "user-agent" || lower == "referer"
        })
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stored(referer: &str) -> Vec<(String, String)> {
        vec![
            ("Referer".to_string(), referer.to_string()),
            ("Cookie".to_string(), "session=abc".to_string()),
            ("Authorization".to_string(), "Bearer tok".to_string()),
            ("X-Api-Key".to_string(), "secret".to_string()),
            ("User-Agent".to_string(), "TestUA".to_string()),
        ]
    }

    #[test]
    fn keeps_credentials_for_session_host_despite_foreign_referer() {
        // The real-world MovieBox case: Referer is a unrelated site but the
        // CDN cookie is issued for the session host — it must be forwarded.
        let out = build_headers(
            &stored("https://sportslive.wine/watch"),
            "https://cdn.example.com/seg.ts",
            "https://cdn.example.com/index.mpd",
        );
        assert!(out.iter().any(|(n, _)| n.eq_ignore_ascii_case("cookie")), "{out:?}");
    }

    #[test]
    fn strips_credentials_for_other_hosts() {
        let out = build_headers(
            &stored("https://cdn.example.com/watch"),
            "https://other.example.com/seg.ts",
            "https://cdn.example.com/index.mpd",
        );
        for banned in ["cookie", "authorization", "x-api-key"] {
            assert!(out.iter().all(|(n, _)| !n.eq_ignore_ascii_case(banned)), "{banned} leaked: {out:?}");
        }
        assert!(out.iter().any(|(n, _)| n.eq_ignore_ascii_case("user-agent")), "{out:?}");
    }

    #[test]
    fn strips_credentials_for_cleartext_targets() {
        // Same host over http: host matches, but credentials must not leak.
        let out = build_headers(
            &stored("http://cdn.example.com/watch"),
            "http://cdn.example.com/seg.ts",
            "http://cdn.example.com/index.mpd",
        );
        for banned in ["cookie", "authorization", "x-api-key"] {
            assert!(out.iter().all(|(n, _)| !n.eq_ignore_ascii_case(banned)), "{banned} leaked: {out:?}");
        }
        assert!(out.iter().any(|(n, _)| n.eq_ignore_ascii_case("user-agent")), "{out:?}");
    }
}
