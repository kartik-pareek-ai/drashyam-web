//! Header injection helpers for the HTTP stream proxy.
//!
//! Mirrors DRASHYAM's `proxy::should_forward_header` / `extract_host_authority`
//! logic (those are `pub(crate)` upstream, so the tiny helpers are re-implemented
//! here): when the target URL is on the same host as the `Referer` header, all
//! stored headers are forwarded; otherwise only `User-Agent` and `Referer` are
//! sent so signed cookies never leak to a different origin.

/// Extract `host[:port]` authority from an http(s) URL.
pub fn host_authority(url: &str) -> Option<String> {
    let after_scheme = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))?;
    let authority = after_scheme.split('/').next()?;
    if authority.is_empty() {
        None
    } else {
        Some(authority.to_ascii_lowercase())
    }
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
    let target_host = host_authority(target_url);
    let referer_host = stored
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("referer"))
        .and_then(|(_, value)| host_authority(value));
    let same_host = target_host.is_some() && target_host == referer_host;

    stored
        .iter()
        .filter(|(name, _)| {
            !is_hop_by_hop(name)
                && (same_host
                    || name.eq_ignore_ascii_case("user-agent")
                    || name.eq_ignore_ascii_case("referer"))
        })
        .cloned()
        .collect()
}
