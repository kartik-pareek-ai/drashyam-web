//! DASH (.mpd) and HLS (.m3u8) manifest rewriting for the web proxy.
//!
//! The browser's video player (dash.js / hls.js / native HLS) receives a
//! manifest whose every media URL has been rewritten to point back at
//! `/api/proxy/{session}?u=<absolute upstream url>`. Our proxy then injects the
//! stored headers (CloudFront cookies, Referer, User-Agent) on each segment
//! request.

use crate::state::ProxySession;
use url::Url;

pub struct ManifestProxy<'a> {
    pub path: &'a str,
    pub session: &'a ProxySession,
}

/// Percent-encode an upstream URL for use as the `u` query parameter.
/// Encoding the whole value keeps `&`, `=`, quotes etc. safe inside both
/// XML attributes and m3u8 playlists. DASH template tokens such as `$Number$`
/// or `$Number%05d$` are masked before encoding and restored afterwards so
/// players still recognise them as substitution points.
/// True when the text between two `$` chars is a valid DASH template token:
/// `$Name$` or `$Name%05d$` where Name is alphanumeric. Anything else (query
/// params, signatures) stays percent-encoded.
fn is_dash_token(inner: &str) -> bool {
    let (name, fmt) = match inner.find('%') {
        Some(i) => (&inner[..i], Some(&inner[i + 1..])),
        None => (inner, None),
    };
    !name.is_empty()
        && name.chars().all(|c| c.is_ascii_alphanumeric())
        && fmt.is_none_or(|f| !f.is_empty() && f.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn wrap_url(proxy_base: &ManifestProxy, upstream: &str) -> String {
    if let Ok(url) = Url::parse(upstream) {
        proxy_base.session.register_reference(&url);
    }
    let mut encoded = format!("{}?u=", proxy_base.path);
    let mut rest = upstream;
    let append = |out: &mut String, text: &str| {
        out.extend(url::form_urlencoded::byte_serialize(text.as_bytes()));
    };
    while let Some(start) = rest.find('$') {
        append(&mut encoded, &rest[..start]);
        rest = &rest[start..];
        if let Some(end) = rest[1..].find('$') {
            if is_dash_token(&rest[1..end + 1]) {
                encoded.push_str(&rest[..end + 2]);
                rest = &rest[end + 2..];
                continue;
            }
        }
        encoded.push_str("%24");
        rest = &rest[1..];
    }
    append(&mut encoded, rest);
    encoded
}

/// Decode the five predefined XML entities. MPD attribute values escape `&` as
/// `&amp;` etc.; we must restore the real URL before wrapping it, otherwise the
/// upstream would receive the literal entity text.
fn xml_unescape(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    input
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

/// Resolve `reference` against `base` and wrap it for the proxy.
/// Returns `None` when the reference should be left untouched.
fn wrap_reference(reference: &str, base: &Url, proxy_base: &ManifestProxy) -> Option<String> {
    let trimmed = reference.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("data:") {
        return None;
    }
    if trimmed.starts_with("/api/proxy/") {
        return None;
    }
    // Already absolute http(s) — re-wrap so it carries the session.
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return Some(wrap_url(proxy_base, &xml_unescape(trimmed)));
    }
    // Protocol-relative URL.
    if let Some(rest) = trimmed.strip_prefix("//") {
        let scheme = base.scheme();
        let absolute = format!("{scheme}://{rest}");
        return Some(wrap_url(proxy_base, &xml_unescape(&absolute)));
    }
    // Relative reference — resolve against the manifest URL.
    let unescaped = xml_unescape(trimmed);
    match base.join(&unescaped) {
        Ok(resolved) if resolved.scheme() == "http" || resolved.scheme() == "https" => {
            Some(wrap_url(proxy_base, resolved.as_str()))
        }
        _ => None,
    }
}

/// Local name of an XML tag (`<dash:Period>` -> `Period`).
fn local_name(tag: &str) -> &str {
    let name_end = tag
        .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
        .unwrap_or(tag.len());
    let name = &tag[..name_end];
    name.rsplit(':').next().unwrap_or(name)
}

/// If the absolute URL at `pos` inside a tag interior belongs to an
/// `xmlns*`/`schemaLocation` attribute, it is an identifier, not a fetchable
/// URL, and must stay literal.
fn in_xmlns_attr(fragment: &str, pos: usize) -> bool {
    let Some(eq) = fragment[..pos].rfind('=') else {
        return false;
    };
    let head = fragment[..eq].trim_end();
    let name = head
        .rsplit(|c: char| c.is_whitespace())
        .next()
        .unwrap_or("");
    name.contains("xmlns") || name.ends_with("schemaLocation")
}

/// Rewrite URLs inside one tag's interior (element name + attributes),
/// resolving attribute references against `effective` — the BaseURL scope
/// the element lives in.
fn rewrite_tag_inner(inner: &str, effective: &Url, proxy_base: &ManifestProxy) -> String {
    const ATTRS: [&str; 3] = ["media", "initialization", "sourceURL"];
    let mut out = String::with_capacity(inner.len() + 256);
    let mut rest = inner;
    loop {
        let http_pos = ["http://", "https://"]
            .iter()
            .filter_map(|needle| rest.find(needle))
            .min();
        let mut earliest: Option<(usize, u8)> = http_pos.map(|p| (p, 0));
        for attr in ATTRS {
            for quote in ['"', '\''] {
                let needle = format!("{attr}={quote}");
                if let Some(pos) = rest.find(&needle) {
                    let value_pos = pos + needle.len();
                    if earliest.is_none_or(|(p, _)| value_pos < p) {
                        earliest = Some((value_pos, 1));
                    }
                }
            }
        }
        let Some((pos, kind)) = earliest else { break };
        out.push_str(&rest[..pos]);
        match kind {
            0 => {
                let tail = &rest[pos..];
                let end = tail
                    .find(|c: char| {
                        matches!(
                            c,
                            '"' | '\'' | '<' | '>' | ' ' | '\t' | '\r' | '\n' | ')' | ']' | '}'
                        )
                    })
                    .unwrap_or(tail.len());
                let url_text = &tail[..end];
                // `pos` is relative to `rest`; check the whole fragment prefix.
                let abs_pos = inner.len() - rest.len() + pos;
                if in_xmlns_attr(inner, abs_pos) {
                    out.push_str(url_text);
                } else {
                    out.push_str(&wrap_url(proxy_base, &xml_unescape(url_text)));
                }
                rest = &tail[end..];
            }
            _ => {
                let tail = &rest[pos..];
                let quote = rest[pos - 1..].chars().next().unwrap_or('"');
                let end = tail.find(quote).unwrap_or(tail.len());
                let value = &tail[..end];
                match wrap_reference(value, effective, proxy_base) {
                    Some(wrapped) => out.push_str(&wrapped),
                    None => out.push_str(value),
                }
                rest = &tail[end..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// Rewrite a DASH MPD document in a single pass that tracks the XML element
/// stack, so relative references (`media=`, `initialization=`, `sourceURL=`)
/// resolve against the effective `<BaseURL>` in scope — not just the
/// manifest URL. Handles:
/// - absolute `http(s)://` URLs in text content
/// - `media=`, `initialization=`, `sourceURL=` and other URL attributes
/// - `<BaseURL>` elements, including nesting (child BaseURLs resolve against
///   the inherited effective base and update it for following siblings)
pub fn rewrite_mpd(text: &str, manifest_url: &str, proxy_base: &ManifestProxy) -> Option<String> {
    let base = match Url::parse(manifest_url) {
        Ok(u) => u,
        Err(_) => return None,
    };
    let mut out = String::with_capacity(text.len() + 1024);
    let mut rest = text;
    // Effective base URL per open element; children inherit their parent's.
    let mut stack: Vec<Url> = vec![base.clone()];

    loop {
        if out.len() > 8 * 1024 * 1024 || stack.len() > 64 || stack.last()?.as_str().len() > 8192 {
            return None;
        }
        // Earliest of: absolute URL in text, or a tag boundary.
        let tag_pos = rest.find('<');
        let before_tag = &rest[..tag_pos.unwrap_or(rest.len())];
        let http_pos = ["http://", "https://"]
            .iter()
            .filter_map(|needle| before_tag.find(needle))
            .min();
        let earliest: Option<(usize, u8)> = match (http_pos, tag_pos) {
            (Some(h), Some(t)) => Some(if h < t { (h, 0) } else { (t, 1) }),
            (Some(h), None) => Some((h, 0)),
            (None, Some(t)) => Some((t, 1)),
            (None, None) => None,
        };
        let Some((pos, kind)) = earliest else { break };
        out.push_str(&rest[..pos]);

        match kind {
            0 => {
                // Absolute URL in text content (tag interiors are consumed by
                // the tag branch, so xmlns/schemaLocation attrs never reach
                // here).
                let tail = &rest[pos..];
                let end = tail
                    .find(|c: char| {
                        matches!(
                            c,
                            '"' | '\'' | '<' | '>' | ' ' | '\t' | '\r' | '\n' | ')' | ']' | '}'
                        )
                    })
                    .unwrap_or(tail.len());
                let url_text = &tail[..end];
                out.push_str(&wrap_url(proxy_base, &xml_unescape(url_text)));
                rest = &tail[end..];
            }
            _ => {
                // Tag boundary — maintain the element stack.
                rest = &rest[pos..];
                if rest.starts_with("<!--") {
                    let end = rest.find("-->").map(|i| i + 3).unwrap_or(rest.len());
                    out.push_str(&rest[..end]);
                    rest = &rest[end..];
                    continue;
                }
                if rest.starts_with("<![CDATA[") {
                    let end = rest.find("]]>").map(|i| i + 3).unwrap_or(rest.len());
                    out.push_str(&rest[..end]);
                    rest = &rest[end..];
                    continue;
                }
                if rest.starts_with("<?") || rest.starts_with("<!") {
                    let end = rest.find('>').map(|i| i + 1).unwrap_or(rest.len());
                    out.push_str(&rest[..end]);
                    rest = &rest[end..];
                    continue;
                }
                if rest.starts_with("</") {
                    let end = rest.find('>').map(|i| i + 1).unwrap_or(rest.len());
                    out.push_str(&rest[..end]);
                    rest = &rest[end..];
                    if stack.len() > 1 {
                        stack.pop();
                    }
                    continue;
                }
                // Start tag.
                let Some(gt) = rest.find('>').map(|i| i + 1) else {
                    break;
                };
                if gt > 16384 {
                    return None;
                }
                let tag = &rest[..gt];
                rest = &rest[gt..];
                let self_closing = tag[..tag.len().saturating_sub(1)].trim_end().ends_with('/');
                let qname_end = tag[1..]
                    .find(|c: char| c.is_whitespace() || c == '/' || c == '>')
                    .map(|i| i + 1)
                    .unwrap_or(tag.len());
                let qname = &tag[1..qname_end];

                if local_name(qname) == "BaseURL" && !self_closing {
                    // Leaf element: resolve its text against the inherited
                    // effective base, emit wrapped, and update the parent's
                    // base for following siblings/descendants.
                    out.push_str(tag);
                    let close = format!("</{qname}>");
                    match rest.find(&close) {
                        Some(end) => {
                            let inner = &rest[..end];
                            let trimmed = inner.trim();
                            let effective = stack.last().cloned().unwrap_or_else(|| base.clone());
                            let resolved = if trimmed.is_empty()
                                || trimmed.starts_with('#')
                                || trimmed.starts_with("data:")
                            {
                                None
                            } else {
                                let real = xml_unescape(trimmed);
                                let parsed = if real.starts_with("http://")
                                    || real.starts_with("https://")
                                {
                                    Url::parse(&real).ok()
                                } else if let Some(proto) = real.strip_prefix("//") {
                                    Url::parse(&format!("{}://{}", effective.scheme(), proto)).ok()
                                } else {
                                    effective.join(&real).ok()
                                };
                                parsed.filter(|u| u.scheme() == "http" || u.scheme() == "https")
                            };
                            match resolved {
                                Some(abs) => {
                                    if let Some(top) = stack.last_mut() {
                                        *top = abs.clone();
                                    }
                                    out.push_str(&wrap_url(proxy_base, abs.as_str()));
                                }
                                None => out.push_str(inner),
                            }
                            out.push_str(&close);
                            rest = &rest[end + close.len()..];
                        }
                        None => {
                            out.push_str(rest);
                            rest = "";
                        }
                    }
                    continue;
                }

                // Rewrite URLs inside the tag's attributes, resolving
                // against the parent's effective base (this element's own
                // BaseURL children update it for what follows).
                let inner = &tag[1..tag.len() - 1];
                let effective = stack.last().cloned().unwrap_or_else(|| base.clone());
                out.push('<');
                out.push_str(&rewrite_tag_inner(inner, &effective, proxy_base));
                out.push('>');

                if !self_closing {
                    stack.push(effective);
                }
            }
        }
    }
    out.push_str(rest);
    (out.len() <= 8 * 1024 * 1024).then_some(out)
}

/// Rewrite an HLS playlist (.m3u8 / master or media playlist).
pub fn rewrite_m3u8(text: &str, playlist_url: &str, proxy_base: &ManifestProxy) -> Option<String> {
    let base = match Url::parse(playlist_url) {
        Ok(u) => u,
        Err(_) => return None,
    };
    let mut out = String::with_capacity(text.len() + 1024);
    for line in text.lines() {
        if out.len() > 8 * 1024 * 1024 || line.len() > 16384 {
            return None;
        }
        let trimmed = line.trim_end();
        if trimmed.starts_with('#') {
            // Rewrite URI="..." attributes inside tags like
            // EXT-X-KEY, EXT-X-MAP, EXT-X-MEDIA, EXT-X-I-FRAME-STREAM-INF.
            if trimmed.contains("URI=") {
                out.push_str(&rewrite_tag_uris(trimmed, &base, proxy_base));
            } else {
                out.push_str(trimmed);
            }
        } else if trimmed.trim().is_empty() {
            out.push('\n');
        } else {
            match wrap_reference(trimmed.trim(), &base, proxy_base) {
                Some(w) => out.push_str(&w),
                None => out.push_str(trimmed.trim()),
            }
        }
        out.push('\n');
    }
    (out.len() <= 8 * 1024 * 1024).then_some(out)
}

fn rewrite_tag_uris(tag: &str, base: &Url, proxy_base: &ManifestProxy) -> String {
    // Find URI="..." occurrences and rewrite each value.
    let mut result = String::with_capacity(tag.len() + 256);
    let mut rest = tag;
    loop {
        // find URI= followed by quote
        let pos = rest.find("URI=");
        let Some(pos) = pos else {
            result.push_str(rest);
            break;
        };
        let after_eq = pos + 4;
        let bytes = rest.as_bytes();
        if after_eq >= bytes.len() {
            result.push_str(rest);
            break;
        }
        let quote = bytes[after_eq] as char;
        if quote != '"' && quote != '\'' {
            result.push_str(&rest[..after_eq]);
            rest = &rest[after_eq..];
            continue;
        }
        let value_start = after_eq + 1;
        let tail = &rest[value_start..];
        let Some(end) = tail.find(quote) else {
            result.push_str(rest);
            break;
        };
        let value = &tail[..end];
        result.push_str(&rest[..value_start]);
        match wrap_reference(value, base, proxy_base) {
            Some(w) => result.push_str(&w),
            None => result.push_str(value),
        }
        result.push(quote);
        rest = &tail[end + 1..];
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn session() -> ProxySession {
        ProxySession::new("https://origin.example.com/index".into(), vec![])
    }

    #[test]
    fn wraps_absolute_mpd_urls() {
        let mpd = r#"<MPD><Period><AdaptationSet><Representation><BaseURL>https://cdn.example.com/dash/x/</BaseURL></Representation></AdaptationSet></Period></MPD>"#;
        let out = rewrite_mpd(
            mpd,
            "https://cdn.example.com/dash/x/index.mpd",
            &ManifestProxy {
                path: "/api/proxy/s1",
                session: &session(),
            },
        )
        .unwrap();
        assert!(out.contains("/api/proxy/s1?u="), "{out}");
        assert!(out.contains("cdn.example.com"), "{out}");
    }

    #[test]
    fn resolves_relative_segment_template() {
        let mpd = r#"<SegmentTemplate media="video/$Number$.m4s" initialization="init.mp4"/>"#;
        let out = rewrite_mpd(
            mpd,
            "https://cdn.example.com/dash/x/index.mpd",
            &ManifestProxy {
                path: "/api/proxy/s1",
                session: &session(),
            },
        )
        .unwrap();
        assert!(out.contains("media=\"/api/proxy/s1?u="), "{out}");
        assert!(out.contains("initialization=\"/api/proxy/s1?u="), "{out}");
        assert!(out.contains("cdn.example.com%2Fdash%2Fx%2Fvideo"), "{out}");
        assert!(
            out.contains("$Number$"),
            "template token must survive encoding: {out}"
        );
    }

    #[test]
    fn nested_base_url_resolves_against_parent() {
        let mpd = concat!(
            r#"<MPD><Period><BaseURL>https://cdn.example.com/media/</BaseURL>"#,
            r#"<AdaptationSet><Representation><BaseURL>video/</BaseURL>"#,
            r#"<SegmentTemplate media="$Number$.m4s"/></Representation>"#,
            r#"</AdaptationSet></Period></MPD>"#
        );
        let out = rewrite_mpd(
            mpd,
            "https://origin.example.com/catalog/index.mpd",
            &ManifestProxy {
                path: "/api/proxy/s1",
                session: &session(),
            },
        )
        .unwrap();
        // Inner BaseURL must resolve against the Period BaseURL, not the MPD.
        assert!(out.contains("cdn.example.com%2Fmedia%2Fvideo"), "{out}");
        assert!(!out.contains("catalog%2Fvideo"), "{out}");
        // Segment references resolve against the effective BaseURL too.
        assert!(
            out.contains("cdn.example.com%2Fmedia%2Fvideo%2F$Number$.m4s"),
            "{out}"
        );
        assert!(!out.contains("catalog%2F$Number$"), "{out}");
    }

    #[test]
    fn rewrites_m3u8_lines_and_key_uri() {
        let pl = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\nchunk0.ts\nhttps://cdn.example.com/chunk1.ts\n";
        let out = rewrite_m3u8(
            pl,
            "https://cdn.example.com/live/index.m3u8",
            &ManifestProxy {
                path: "/api/proxy/s2",
                session: &session(),
            },
        )
        .unwrap();
        assert!(out.contains("/api/proxy/s2?u="), "{out}");
        assert!(!out.lines().any(|l| l.trim() == "chunk0.ts"), "{out}");
        assert!(
            out.contains("cdn.example.com%2Fchunk1.ts")
                || out.contains("cdn.example.com/live/chunk0"),
            "{out}"
        );
    }
}
