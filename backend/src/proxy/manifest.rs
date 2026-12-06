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
/// XML attributes and m3u8 playlists. DASH template tokens such as `$Number$`
/// or `$Number%05d$` are masked before encoding and restored afterwards so
/// players still recognise them as substitution points.
fn wrap_url(proxy_base: &str, upstream: &str) -> String {
    let mut tokens: Vec<&str> = Vec::new();
    let mut masked = String::with_capacity(upstream.len());
    let mut rest = upstream;
    while let Some(start) = rest.find('$') {
        masked.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('$') {
            Some(end) => {
                let token_len = end + 2; // both '$' chars
                tokens.push(&rest[start..start + token_len]);
                masked.push_str(&format!("DRASHYMPLTOKEN{}END", tokens.len() - 1));
                rest = &rest[start + token_len..];
            }
            None => {
                masked.push('$');
                rest = after;
            }
        }
    }
    masked.push_str(rest);

    let mut encoded = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("u", &masked)
        .finish();
    for (i, token) in tokens.iter().enumerate() {
        encoded = encoded.replace(&format!("DRASHYMPLTOKEN{i}END"), token);
    }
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

    loop {
        // Find the earliest interesting token: absolute URL, or a known attr.
        // Scanning must not depend on "http" appearing later in the document —
        // a relative-only MPD (or one whose last URL precedes trailing
        // attributes) still needs every reference rewritten.
        let http_pos = ["http://", "https://"]
            .iter()
            .filter_map(|needle| rest.find(needle))
            .min();
        let mut earliest: Option<(usize, usize)> = http_pos.map(|p| (p, 0));
        for attr in ATTRS {
            for quote in ['"', '\''] {
                let needle = format!("{attr}={quote}");
                if let Some(pos) = rest.find(&needle) {
                    let value_pos = pos + needle.len();
                    let is_better = earliest.is_none_or(|(p, _)| value_pos < p);
                    if is_better {
                        earliest = Some((value_pos, 1));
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

/// Local name of an XML tag (`<dash:Period>` -> `Period`).
fn local_name(tag: &str) -> &str {
    let name_end = tag
        .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
        .unwrap_or(tag.len());
    let name = &tag[..name_end];
    name.rsplit(':').next().unwrap_or(name)
}

/// If `inner` is already proxy-wrapped (`/api/proxy/..?u=...`), recover the
/// real upstream URL for base-URL bookkeeping.
fn unwrap_proxy_url(inner: &str) -> Option<String> {
    if !inner.trim_start().starts_with("/api/proxy/") {
        return None;
    }
    let query = inner.split_once('?')?.1;
    for pair in url::form_urlencoded::parse(query.as_bytes()) {
        if pair.0 == "u" {
            return Some(pair.1.into_owned());
        }
    }
    None
}

/// Rewrite `<BaseURL>` elements. Nested BaseURLs resolve against the effective
/// base inherited from their ancestors (manifest URL -> outer BaseURLs -> ...),
/// per the DASH spec, instead of always resolving against the manifest URL.
fn rewrite_base_urls(text: &str, base: &Url, proxy_base: &str) -> String {
    let mut result = String::with_capacity(text.len());
    // Stack of effective base URLs, one per open element. Children inherit
    // their parent's effective base; a `<BaseURL>` child updates it.
    let mut stack: Vec<Url> = vec![base.clone()];
    let mut rest = text;

    while let Some(lt) = rest.find('<') {
        result.push_str(&rest[..lt]);
        rest = &rest[lt..];

        if rest.starts_with("<!--") {
            let end = rest.find("-->").map(|i| i + 3).unwrap_or(rest.len());
            result.push_str(&rest[..end]);
            rest = &rest[end..];
            continue;
        }
        if rest.starts_with("<![CDATA[") {
            let end = rest.find("]]>").map(|i| i + 3).unwrap_or(rest.len());
            result.push_str(&rest[..end]);
            rest = &rest[end..];
            continue;
        }
        if rest.starts_with("<?") || rest.starts_with("<!") {
            let end = rest.find('>').map(|i| i + 1).unwrap_or(rest.len());
            result.push_str(&rest[..end]);
            rest = &rest[end..];
            continue;
        }

        if let Some(after) = rest.strip_prefix("</") {
            let end = after.find('>').map(|i| i + 1).unwrap_or(after.len());
            result.push_str(&rest[..end + 2]);
            rest = &rest[end + 2..];
            if stack.len() > 1 {
                stack.pop();
            }
            continue;
        }

        // Start tag: copy through '>'.
        let gt = rest.find('>').map(|i| i + 1).unwrap_or(rest.len());
        let tag = &rest[..gt];
        result.push_str(tag);
        rest = &rest[gt..];

        let self_closing = tag[..tag.len().saturating_sub(1)]
            .trim_end()
            .ends_with('/');
        let name = local_name(tag.trim_start_matches('<'));

        if name == "BaseURL" && !self_closing {
            // Leaf element: grab its text content.
            if let Some(end) = rest.find("</BaseURL>") {
                let inner = &rest[..end];
                let effective = stack.last().cloned().unwrap_or_else(|| base.clone());
                // The real upstream URL — either literal text or the `u`
                // parameter when pass 1 already wrapped an absolute URL.
                let real = unwrap_proxy_url(inner)
                    .unwrap_or_else(|| xml_unescape(inner.trim()));
                let resolved = effective.join(&real).ok().filter(|u| {
                    u.scheme() == "http" || u.scheme() == "https"
                });
                match resolved {
                    Some(abs) => {
                        // Update the parent's effective base for following
                        // siblings/descendants, then emit the wrapped URL.
                        if let Some(top) = stack.last_mut() {
                            *top = abs.clone();
                        }
                        result.push_str(&wrap_url(proxy_base, abs.as_str()));
                    }
                    None => result.push_str(inner),
                }
                result.push_str("</BaseURL>");
                rest = &rest[end + "</BaseURL>".len()..];
                continue;
            }
            // Unterminated — emit the remainder untouched.
            result.push_str(rest);
            return result;
        }

        if !self_closing {
            // Child inherits the parent's current effective base.
            let inherited = stack.last().cloned().unwrap_or_else(|| base.clone());
            stack.push(inherited);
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
        assert!(out.contains("$Number$"), "template token must survive encoding: {out}");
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
            "/api/proxy/s1",
        );
        // Inner BaseURL must resolve against the Period BaseURL, not the MPD.
        assert!(out.contains("cdn.example.com%2Fmedia%2Fvideo"), "{out}");
        assert!(!out.contains("catalog%2Fvideo"), "{out}");
    }

    #[test]
    fn rewrites_m3u8_lines_and_key_uri() {
        let pl = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\nchunk0.ts\nhttps://cdn.example.com/chunk1.ts\n";
        let out = rewrite_m3u8(pl, "https://cdn.example.com/live/index.m3u8", "/api/proxy/s2");
        assert!(out.contains("/api/proxy/s2?u="), "{out}");
        assert!(!out.lines().any(|l| l.trim() == "chunk0.ts"), "{out}");
        assert!(out.contains("cdn.example.com%2Fchunk1.ts") || out.contains("cdn.example.com/live/chunk0"), "{out}");
    }
}
