//! DASH (.mpd) and HLS (.m3u8) manifest rewriting for the web proxy.
//!
//! The browser's video player (dash.js / hls.js / native HLS) receives a
//! manifest whose every media URL has been rewritten to point back at
//! `/api/proxy/{session}?u=<absolute upstream url>`. Our proxy then injects the
//! stored headers (CloudFront cookies, Referer, User-Agent) on each segment
//! request.

use url::Url;

/// Percent-encode an upstream URL for use as the `u` query parameter.
/// Encoding the whole value keeps `&`, `=`, quotes etc. safe inside both
/// XML attributes and m3u8 playlists.
fn wrap_url(proxy_base: &str, upstream: &str) -> String {
    let encoded = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("u", upstream)
        .finish();
    format!("{proxy_base}?{encoded}")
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
fn wrap_reference(reference: &str, base: &Url, proxy_base: &str) -> Option<String> {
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

/// Rewrite a DASH MPD document. Handles:
/// - absolute `http(s)://` URLs anywhere in the text
/// - `media=`, `initialization=`, `sourceURL=` attributes (SegmentTemplate etc.)
/// - `<BaseURL>...</BaseURL>` elements
pub fn rewrite_mpd(text: &str, manifest_url: &str, proxy_base: &str) -> String {
    let base = match Url::parse(manifest_url) {
        Ok(u) => u,
        Err(_) => return text.to_string(),
    };
    let mut out = String::with_capacity(text.len() + 1024);
    let mut rest = text;

    // Attribute-style relative URLs.
    const ATTRS: [&str; 3] = ["media", "initialization", "sourceURL"];

    while let Some(http_idx) = rest.find("http") {
        // Find the earliest interesting token: absolute URL, or a known attr.
        let mut earliest: Option<(usize, usize)> = None; // (pos, kind) kind 0=url 1=attr
        if rest[http_idx..].starts_with("http://") || rest[http_idx..].starts_with("https://") {
            earliest = Some((http_idx, 0));
        }
        for attr in ATTRS {
            for quote in ['"', '\''] {
                let needle = format!("{attr}={quote}");
                if let Some(pos) = rest.find(&needle) {
                    let is_better = earliest.is_none_or(|(p, _)| pos < p);
                    if is_better {
                        earliest = Some((pos + needle.len(), 1));
                    }
                }
            }
        }
        // <BaseURL> handling is covered by absolute scan + relative below.

        let Some((pos, kind)) = earliest else { break };

        out.push_str(&rest[..pos]);
        if kind == 0 {
            // Consume the absolute URL.
            let tail = &rest[pos..];
            let end = tail
                .find(|c: char| matches!(c, '"' | '\'' | '<' | '>' | ' ' | '\t' | '\r' | '\n' | ')' | ']' | '}'))
                .unwrap_or(tail.len());
            let url_text = &tail[..end];
            // Skip namespace declarations (xmlns=, schemaLocation) — they are
            // identifiers, not fetchable URLs, and must stay literal.
            let prefix = &rest[..pos];
            let in_xmlns_tag = prefix
                .rfind('<')
                .is_some_and(|lt| prefix[lt..].contains("xmlns") || prefix[lt..].contains("schemaLocation"));
            if in_xmlns_tag {
                out.push_str(url_text);
            } else {
                out.push_str(&wrap_url(proxy_base, &xml_unescape(url_text)));
            }
            rest = &tail[end..];
        } else {
            // kind == 1: pos points just after `attr="` — consume until quote.
            let tail = &rest[pos..];
            let quote = rest[pos - 1..].chars().next().unwrap_or('"');
            let end = tail.find(quote).unwrap_or(tail.len());
            let value = &tail[..end];
            match wrap_reference(value, &base, proxy_base) {
                Some(wrapped) => out.push_str(&wrapped),
                None => out.push_str(value),
            }
            // Re-emit the opening quote context: we consumed `attr="` already?
            // No — `pos` is after the quote char, and `rest[..pos]` included it.
            rest = &tail[end..];
        }
    }
    out.push_str(rest);

    rewrite_base_urls(&out, &base, proxy_base)
}

fn rewrite_base_urls(text: &str, base: &Url, proxy_base: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(idx) = rest.find("<BaseURL>") {
        result.push_str(&rest[..idx + "<BaseURL>".len()]);
        rest = &rest[idx + "<BaseURL>".len()..];
        if let Some(end) = rest.find("</BaseURL>") {
            let inner = &rest[..end];
            match wrap_reference(inner, base, proxy_base) {
                Some(w) => result.push_str(&w),
                None => result.push_str(inner),
            }
            result.push_str("</BaseURL>");
            rest = &rest[end + "</BaseURL>".len()..];
        } else {
            result.push_str(rest);
            return result;
        }
    }
    result.push_str(rest);
    result
}

/// Rewrite an HLS playlist (.m3u8 / master or media playlist).
pub fn rewrite_m3u8(text: &str, playlist_url: &str, proxy_base: &str) -> String {
    let base = match Url::parse(playlist_url) {
        Ok(u) => u,
        Err(_) => return text.to_string(),
    };
    let mut out = String::with_capacity(text.len() + 1024);
    for line in text.lines() {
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
    out
}

fn rewrite_tag_uris(tag: &str, base: &Url, proxy_base: &str) -> String {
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

    #[test]
    fn wraps_absolute_mpd_urls() {
        let mpd = r#"<MPD><Period><AdaptationSet><Representation><BaseURL>https://cdn.example.com/dash/x/</BaseURL></Representation></AdaptationSet></Period></MPD>"#;
        let out = rewrite_mpd(mpd, "https://cdn.example.com/dash/x/index.mpd", "/api/proxy/s1");
        assert!(out.contains("/api/proxy/s1?u="), "{out}");
        assert!(out.contains("cdn.example.com"), "{out}");
    }

    #[test]
    fn resolves_relative_segment_template() {
        let mpd = r#"<SegmentTemplate media="video/$Number$.m4s" initialization="init.mp4"/>"#;
        let out = rewrite_mpd(
            mpd,
            "https://cdn.example.com/dash/x/index.mpd",
            "/api/proxy/s1",
        );
        assert!(out.contains("media=\"/api/proxy/s1?u="), "{out}");
        assert!(out.contains("initialization=\"/api/proxy/s1?u="), "{out}");
        assert!(out.contains("cdn.example.com%2Fdash%2Fx%2Fvideo"), "{out}");
    }

    #[test]
    fn rewrites_m3u8_lines_and_key_uri() {
        let pl = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\nchunk0.ts\nhttps://cdn.example.com/chunk1.ts\n";
        let out = rewrite_m3u8(pl, "https://cdn.example.com/live/index.m3u8", "/api/proxy/s2");
        assert!(out.contains("URI=\"/api/proxy/s2?u="), "{out}");
        assert!(out.contains("chunk0.ts") == false, "{out}");
        assert!(out.contains("cdn.example.com%2Fchunk1.ts") || out.contains("cdn.example.com/live/chunk0"), "{out}");
    }
}
