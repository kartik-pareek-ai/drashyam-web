//! SSRF guard for user-influenced upstream URLs.
//!
//! The proxy and poster endpoints accept absolute URLs. Without checks an
//! attacker could bounce requests off this server into the local network,
//! cloud metadata endpoints (169.254.169.254) or internal services. Every
//! outbound fetch of a caller-supplied URL must go through
//! [`public_addrs`]: scheme allowlist, no embedded credentials, hostname
//! allowlist for obviously-internal names, and a DNS resolution that rejects
//! any private, loopback, link-local or reserved address. The returned
//! addresses are meant to be pinned into the HTTP client
//! (`resolve_to_addrs`) so a DNS rebind between check and connect cannot
//! smuggle the request to an internal IP.

use std::net::{IpAddr, SocketAddr};

use url::{Host, Url};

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
            let seg = v6.segments();
            (seg[0] & 0xe000 != 0x2000)
                || seg[0] == 0x2002
                || (seg[0] == 0x2001 && matches!(seg[1], 0 | 0xdb8))
                || v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || v6.is_unique_local()
                || v6.is_unicast_link_local()
        }
    }
}

/// Validate that `raw` is an absolute http(s) URL pointing at a public host
/// and return the addresses the connection may use.
///
/// Returns `Some((domain, addrs))` where `domain` is `Some` for DNS names
/// (to be pinned via `ClientBuilder::resolve_to_addrs`) and `None` for IP
/// literals (no DNS involved, no rebinding possible). Rejects the URL when
/// *any* resolved address is blocked (defeats round-robin DNS tricks). DNS
/// failures are treated as unsafe — better to refuse playback than risk an
/// internal fetch.
pub async fn public_addrs(raw: &str) -> Option<(Option<String>, Vec<SocketAddr>)> {
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return None;
    }
    // Credentials in the URL are never legitimate for stream CDNs.
    if !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let port = url.port_or_known_default()?;

    match url.host()? {
        // Literal IPs need no DNS lookup — and cannot rebind.
        Host::Ipv4(ip) => {
            if is_blocked_ip(&IpAddr::V4(ip)) {
                return None;
            }
            Some((
                None,
                vec![SocketAddr::new(IpAddr::V4(ip), port)],
            ))
        }
        Host::Ipv6(ip) => {
            if is_blocked_ip(&IpAddr::V6(ip)) {
                return None;
            }
            Some((
                None,
                vec![SocketAddr::new(IpAddr::V6(ip), port)],
            ))
        }
        Host::Domain(domain) => {
            if domain.ends_with("..") {
                return None;
            }
            let domain = domain.trim_end_matches('.').to_ascii_lowercase();
            if domain.is_empty() || is_internal_hostname(&domain) {
                return None;
            }
            let addrs: Vec<SocketAddr> =
                tokio::net::lookup_host((domain.as_str(), port))
                    .await
                    .ok()?
                    .collect();
            if addrs.is_empty() || !addrs.iter().all(|sa| !is_blocked_ip(&sa.ip())) {
                return None;
            }
            Some((Some(domain), addrs))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn rejects_private_and_metadata_literals() {
        for bad in [
            "http://127.0.0.1/x",
            "http://10.0.0.5/x",
            "http://192.168.1.1/x",
            "http://169.254.169.254/latest/meta-data",
            "http://[::1]/x",
            "http://[fd00::1]/x",
            "http://localhost/x",
            "http://user:pass@example.com/x",
            "ftp://example.com/x",
        ] {
            assert!(public_addrs(bad).await.is_none(), "{bad} should be rejected");
        }
    }

    #[tokio::test]
    async fn accepts_public_ip_literals() {
        let (domain, addrs) = public_addrs("http://93.184.216.34/x")
            .await
            .expect("public literal should pass");
        assert!(domain.is_none());
        assert_eq!(addrs[0].ip().to_string(), "93.184.216.34");
        assert_eq!(addrs[0].port(), 80);
    }
}
