//! SSRF guard for user-influenced upstream URLs.
//!
//! The proxy and poster endpoints accept absolute URLs. Without checks an
//! attacker could bounce requests off this server into the local network,
//! cloud metadata endpoints (169.254.169.254) or internal services. Every
//! outbound fetch of a caller-supplied URL must pass [`is_safe_url`] first:
//! scheme allowlist, no embedded credentials, hostname allowlist for
//! obviously-internal names, and a DNS resolution that rejects any private,
//! loopback, link-local or reserved address.

use std::net::IpAddr;

use url::Url;

/// Hostnames that must never be fetched, regardless of DNS answers.
fn is_internal_hostname(host: &str) -> bool {
    host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host.ends_with(".home.arpa")
        || host == "metadata.google.internal"
        || host == "instance-data"
}

/// True when the IP belongs to a range that should never be an upstream:
/// loopback, private (RFC1918), link-local, CGNAT, multicast, reserved and
/// documentation ranges, plus IPv6 unique-local / link-local / mapped forms.
pub fn is_blocked_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
                || v4.is_broadcast()
                || o[0] == 0 // "this" network
                || (o[0] == 100 && (64..=127).contains(&o[1])) // CGNAT 100.64/10
                || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0/24 IETF
                || (o[0] == 198 && (o[1] == 18 || o[1] == 19)) // benchmarking
                || (o[0] == 198 && o[1] == 51 && o[2] == 100) // TEST-NET-2
                || (o[0] == 203 && o[1] == 0 && o[2] == 113) // TEST-NET-3
                || o[0] >= 240 // reserved / broadcast
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_blocked_ip(&IpAddr::V4(mapped));
            }
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
        }
    }
}

/// Validate that `raw` is an absolute http(s) URL pointing at a public host.
///
/// Resolves the hostname and rejects the URL when *any* resolved address is
/// blocked (defeats round-robin DNS tricks). DNS failures are treated as
/// unsafe — better to refuse playback than to risk an internal fetch.
pub async fn is_safe_url(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if url.scheme() != "http" && url.scheme() != "https" {
        return false;
    }
    // Credentials in the URL are never legitimate for stream CDNs.
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || is_internal_hostname(&host) {
        return false;
    }

    // Literal IP — no DNS needed.
    if let Ok(ip) = host.parse::<IpAddr>() {
        return !is_blocked_ip(&ip);
    }

    let port = url.port_or_known_default().unwrap_or(443);
    let addrs = match tokio::net::lookup_host((host.as_str(), port)).await {
        Ok(iter) => iter.collect::<Vec<_>>(),
        Err(_) => return false,
    };
    !addrs.is_empty() && addrs.iter().all(|sa| !is_blocked_ip(&sa.ip()))
}
