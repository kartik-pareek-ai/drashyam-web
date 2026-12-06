//! Header injection helpers for the HTTP stream proxy.
//!
//! Mirrors DRASHYAM's `proxy::should_forward_header` / `extract_host_authority`
//! logic (those are `pub(crate)` upstream, so the tiny helpers are re-implemented
//! here): when the target URL is on the same host as the `Referer` header, all
//! stored headers are forwarded; otherwise only `User-Agent` and `Referer` are
//! sent so signed cookies never leak to a different origin.

/// Extract `scheme://host[:port]` origin from an http(s) URL.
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
/// given the headers stored on a proxy session.
pub fn build_headers(
    stored: &[(String, String)],
    target_url: &str,
) -> Vec<(String, String)> {
    // Full origin comparison (scheme + host + port): credentials stored for an
    // https origin must never be replayed to the same host over plain http.
    let target_origin = origin(target_url);
    let referer_origin = stored
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("referer"))
        .and_then(|(_, value)| origin(value));
    let same_origin = target_origin.is_some() && target_origin == referer_origin;
    // Cleartext targets never receive credentials, even on a same-origin
    // match (an HTTPS->HTTP redirect must not leak cookies).
    let insecure = target_origin.as_deref().is_some_and(|o| o.starts_with("http://"));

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
            same_origin || lower == "user-agent" || lower == "referer"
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
    fn keeps_credentials_for_https_same_origin() {
        let out = build_headers(&stored("https://cdn.example.com/watch"), "https://cdn.example.com/seg.ts");
        assert!(out.iter().any(|(n, _)| n.eq_ignore_ascii_case("cookie")), "{out:?}");
    }

    #[test]
    fn strips_credentials_for_cleartext_targets() {
        // Same host over http: origin matches, but credentials must not leak.
        let out = build_headers(&stored("http://cdn.example.com/watch"), "http://cdn.example.com/seg.ts");
        for banned in ["cookie", "authorization", "x-api-key"] {
            assert!(out.iter().all(|(n, _)| !n.eq_ignore_ascii_case(banned)), "{banned} leaked: {out:?}");
        }
        assert!(out.iter().any(|(n, _)| n.eq_ignore_ascii_case("user-agent")), "{out:?}");
    }

    #[test]
    fn scheme_mismatch_drops_credentials() {
        // https referer vs http target: different origins AND cleartext.
        let out = build_headers(&stored("https://cdn.example.com/watch"), "http://cdn.example.com/seg.ts");
        assert!(out.iter().all(|(n, _)| !n.eq_ignore_ascii_case("cookie")), "{out:?}");
    }
}
