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

    stored
        .iter()
        .filter(|(name, _)| {
            !is_hop_by_hop(name)
                && (same_origin
                    || name.eq_ignore_ascii_case("user-agent")
                    || name.eq_ignore_ascii_case("referer"))
        })
        .cloned()
        .collect()
}
