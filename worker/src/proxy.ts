// Port of backend/src/proxy/{handler,manifest,headers}.rs for Workers.
// Sessions are stateless signed tokens (sessions.ts); manifest-issued URLs
// carry an HMAC `t` param that replaces the Rust issued_reference set.

import { sessionUrl } from "./ssrf";
import {
  readSession,
  signManifestUrl,
  verifyManifestUrl,
} from "./sessions";

const MAX_MANIFEST_BYTES = 8 * 1024 * 1024;
const APP_UA = "DRASHYAM/0.1.0";

interface Ctx {
  secret: string;
}

function jsonError(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// ---------- headers.rs ----------

function hostAuthority(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return u.port ? `${host}:${u.port}` : host;
  } catch {
    return null;
  }
}

function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    return `${u.protocol}//${u.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

const HOP_BY_HOP = new Set([
  "host", "content-length", "transfer-encoding", "connection", "keep-alive",
  "upgrade", "te", "trailer", "proxy-authorization", "proxy-authenticate",
]);

function buildHeaders(
  stored: [string, string][],
  targetUrl: string,
  sessionUrlStr: string,
): [string, string][] {
  const targetAuth = hostAuthority(targetUrl);
  const sessionAuth = hostAuthority(sessionUrlStr);
  const sameHost = targetAuth !== null && targetAuth === sessionAuth;
  const insecure = originOf(targetUrl)?.startsWith("http://") ?? false;
  return stored.filter(([name]) => {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower)) return false;
    if (insecure) return lower === "user-agent" || lower === "referer";
    return sameHost || lower === "user-agent" || lower === "referer";
  });
}

// ---------- filename / download helpers (handler.rs) ----------

function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .split("")
    .map((c) => (/[a-zA-Z0-9._\- ]/.test(c) ? c : "_"))
    .join("")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120);
  return cleaned || "video";
}

function mediaExtension(raw: string, mime: string): string {
  const m = mime.toLowerCase();
  if (m === "video/mp4" || m === "application/mp4") return "mp4";
  if (m === "video/x-matroska" || m === "video/mkv" || m === "application/x-matroska") return "mkv";
  if (m === "video/webm") return "webm";
  if (m === "video/quicktime") return "mov";
  if (m === "video/mp2t") return "ts";
  if (m === "video/x-msvideo") return "avi";
  const clean = raw.split(/[?#]/)[0];
  const ext = clean.includes(".") ? clean.split(".").pop()!.toLowerCase() : "";
  if (["mkv", "webm", "mov", "avi", "ts", "m2ts", "mp4", "m4v"].includes(ext)) {
    return ext === "m2ts" ? "ts" : ext === "m4v" ? "mp4" : ext;
  }
  return "mp4";
}

// ---------- manifest.rs ----------

interface ManifestCtx {
  proxyPath: string;
  sessionId: string;
  secret: string;
}

function isDashToken(inner: string): boolean {
  const pct = inner.indexOf("%");
  const name = pct === -1 ? inner : inner.slice(0, pct);
  const fmt = pct === -1 ? null : inner.slice(pct + 1);
  if (!name || !/^[a-zA-Z0-9]+$/.test(name)) return false;
  if (fmt !== null && (!fmt || !/^[a-zA-Z0-9]+$/.test(fmt))) return false;
  return true;
}

function xmlUnescape(input: string): string {
  if (!input.includes("&")) return input;
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// Percent-encode while preserving $DASH$ tokens; appends &t=<sig>.
async function wrapUrl(mc: ManifestCtx, upstream: string): Promise<string> {
  const sig = await signManifestUrl(mc.secret, mc.sessionId, upstream);
  let encoded = `${mc.proxyPath}?u=`;
  const append = (text: string) => {
    encoded += encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  };
  let rest = upstream;
  while (true) {
    const start = rest.indexOf("$");
    if (start === -1) break;
    append(rest.slice(0, start));
    rest = rest.slice(start);
    const endRel = rest.indexOf("$", 1);
    if (endRel !== -1 && isDashToken(rest.slice(1, endRel))) {
      encoded += rest.slice(0, endRel + 1);
      rest = rest.slice(endRel + 1);
      continue;
    }
    encoded += "%24";
    rest = rest.slice(1);
  }
  append(rest);
  encoded += `&t=${sig}`;
  return encoded;
}

async function wrapReference(reference: string, base: URL, mc: ManifestCtx): Promise<string | null> {
  const trimmed = reference.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("data:")) return null;
  if (trimmed.startsWith("/v/")) return null;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return wrapUrl(mc, xmlUnescape(trimmed));
  }
  if (trimmed.startsWith("//")) {
    return wrapUrl(mc, xmlUnescape(`${base.protocol}//${trimmed.slice(2)}`));
  }
  const unescaped = xmlUnescape(trimmed);
  try {
    const resolved = new URL(unescaped, base);
    if (resolved.protocol === "http:" || resolved.protocol === "https:") {
      return wrapUrl(mc, resolved.toString());
    }
  } catch {
    /* fall through */
  }
  return null;
}

function localName(tag: string): string {
  const end = tag.search(/[\s/>]/);
  const name = end === -1 ? tag : tag.slice(0, end);
  const parts = name.split(":");
  return parts[parts.length - 1];
}

function inXmlnsAttr(fragment: string, pos: number): boolean {
  const eq = fragment.lastIndexOf("=", pos);
  if (eq === -1) return false;
  const head = fragment.slice(0, eq).trimEnd();
  const name = head.split(/\s+/).pop() ?? "";
  return name.includes("xmlns") || name.endsWith("schemaLocation");
}

const URL_ATTRS = ["media", "initialization", "sourceURL"];

async function rewriteTagInner(inner: string, effective: URL, mc: ManifestCtx): Promise<string> {
  let out = "";
  let rest = inner;
  while (true) {
    // Find earliest of: absolute URL or attr="..." pattern.
    let earliest: { pos: number; kind: 0 | 1 } | null = null;
    for (const needle of ["http://", "https://"]) {
      const p = rest.indexOf(needle);
      if (p !== -1 && (earliest === null || p < earliest.pos)) earliest = { pos: p, kind: 0 };
    }
    for (const attr of URL_ATTRS) {
      for (const quote of ['"', "'"]) {
        const needle = `${attr}=${quote}`;
        const p = rest.indexOf(needle);
        if (p !== -1) {
          const valuePos = p + needle.length;
          if (earliest === null || valuePos < earliest.pos) earliest = { pos: valuePos, kind: 1 };
        }
      }
    }
    if (earliest === null) break;
    const { pos, kind } = earliest;
    out += rest.slice(0, pos);
    if (kind === 0) {
      const tail = rest.slice(pos);
      const m = tail.match(/["'<>\s)\]}]/);
      const end = m ? m.index! : tail.length;
      const urlText = tail.slice(0, end);
      const absPos = inner.length - rest.length + pos;
      if (inXmlnsAttr(inner, absPos)) {
        out += urlText;
      } else {
        out += await wrapUrl(mc, xmlUnescape(urlText));
      }
      rest = tail.slice(end);
    } else {
      const tail = rest.slice(pos);
      const quote = rest[pos - 1];
      const end = tail.indexOf(quote);
      const value = end === -1 ? tail : tail.slice(0, end);
      const wrapped = await wrapReference(value, effective, mc);
      out += wrapped ?? value;
      rest = end === -1 ? "" : tail.slice(end);
    }
  }
  out += rest;
  return out;
}

export async function rewriteMpd(text: string, manifestUrl: string, mc: ManifestCtx): Promise<string | null> {
  let base: URL;
  try {
    base = new URL(manifestUrl);
  } catch {
    return null;
  }
  let out = "";
  let rest = text;
  const stack: URL[] = [base];

  while (rest.length > 0) {
    if (out.length > MAX_MANIFEST_BYTES || stack.length > 64) return null;
    if ((stack[stack.length - 1]?.toString().length ?? 0) > 8192) return null;

    const tagPos = rest.indexOf("<");
    const beforeTag = tagPos === -1 ? rest : rest.slice(0, tagPos);
    let httpPos = -1;
    for (const needle of ["http://", "https://"]) {
      const p = beforeTag.indexOf(needle);
      if (p !== -1 && (httpPos === -1 || p < httpPos)) httpPos = p;
    }
    let earliest: { pos: number; kind: 0 | 1 } | null = null;
    if (httpPos !== -1 && (tagPos === -1 || httpPos < tagPos)) earliest = { pos: httpPos, kind: 0 };
    else if (tagPos !== -1) earliest = { pos: tagPos, kind: 1 };
    if (earliest === null) break;
    const { pos, kind } = earliest;
    out += rest.slice(0, pos);

    if (kind === 0) {
      const tail = rest.slice(pos);
      const m = tail.match(/["'<>\s)\]}]/);
      const end = m ? m.index! : tail.length;
      out += await wrapUrl(mc, xmlUnescape(tail.slice(0, end)));
      rest = tail.slice(end);
      continue;
    }

    rest = rest.slice(pos);
    if (rest.startsWith("<!--")) {
      const endRel = rest.indexOf("-->");
      const end = endRel === -1 ? rest.length : endRel + 3;
      out += rest.slice(0, end);
      rest = rest.slice(end);
      continue;
    }
    if (rest.startsWith("<![CDATA[")) {
      const endRel = rest.indexOf("]]>");
      const end = endRel === -1 ? rest.length : endRel + 3;
      out += rest.slice(0, end);
      rest = rest.slice(end);
      continue;
    }
    if (rest.startsWith("<?") || rest.startsWith("<!")) {
      const gt = rest.indexOf(">");
      const end = gt === -1 ? rest.length : gt + 1;
      out += rest.slice(0, end);
      rest = rest.slice(end);
      continue;
    }
    if (rest.startsWith("</")) {
      const gt = rest.indexOf(">");
      const end = gt === -1 ? rest.length : gt + 1;
      out += rest.slice(0, end);
      rest = rest.slice(end);
      if (stack.length > 1) stack.pop();
      continue;
    }
    const gtRel = rest.indexOf(">");
    if (gtRel === -1) break;
    const gt = gtRel + 1;
    if (gt > 16384) return null;
    const tag = rest.slice(0, gt);
    rest = rest.slice(gt);
    const selfClosing = tag.slice(0, -1).trimEnd().endsWith("/");
    const qnameEndRel = tag.slice(1).search(/[\s/>]/);
    const qname = tag.slice(1, qnameEndRel === -1 ? tag.length : qnameEndRel + 1);

    if (localName(qname) === "BaseURL" && !selfClosing) {
      out += tag;
      const close = `</${qname}>`;
      const endRel = rest.indexOf(close);
      if (endRel === -1) {
        out += rest;
        rest = "";
        continue;
      }
      const inner = rest.slice(0, endRel);
      const trimmed = inner.trim();
      const effective = stack[stack.length - 1] ?? base;
      let resolved: URL | null = null;
      if (trimmed && !trimmed.startsWith("#") && !trimmed.startsWith("data:")) {
        const real = xmlUnescape(trimmed);
        try {
          const parsed = real.startsWith("http://") || real.startsWith("https://")
            ? new URL(real)
            : real.startsWith("//")
              ? new URL(`${effective.protocol}${real}`)
              : new URL(real, effective);
          if (parsed.protocol === "http:" || parsed.protocol === "https:") resolved = parsed;
        } catch {
          resolved = null;
        }
      }
      if (resolved) {
        stack[stack.length - 1] = resolved;
        out += await wrapUrl(mc, resolved.toString());
      } else {
        out += inner;
      }
      out += close;
      rest = rest.slice(endRel + close.length);
      continue;
    }

    const inner = tag.slice(1, -1);
    const effective = stack[stack.length - 1] ?? base;
    out += "<";
    out += await rewriteTagInner(inner, effective, mc);
    out += ">";
    if (!selfClosing) stack.push(effective);
  }
  out += rest;
  return out.length <= MAX_MANIFEST_BYTES ? out : null;
}

async function rewriteM3u8(text: string, playlistUrl: string, mc: ManifestCtx): Promise<string | null> {
  let base: URL;
  try {
    base = new URL(playlistUrl);
  } catch {
    return null;
  }
  const outLines: string[] = [];
  let outLen = 0;
  for (const line of text.split("\n")) {
    if (line.length > 16384 || outLen > MAX_MANIFEST_BYTES) return null;
    const trimmedEnd = line.replace(/\r$/, "");
    let outLine: string;
    if (trimmedEnd.startsWith("#")) {
      outLine = trimmedEnd.includes("URI=")
        ? await rewriteTagUris(trimmedEnd, base, mc)
        : trimmedEnd;
    } else if (trimmedEnd.trim() === "") {
      outLine = "";
    } else {
      outLine = (await wrapReference(trimmedEnd.trim(), base, mc)) ?? trimmedEnd.trim();
    }
    outLen += outLine.length + 1;
    outLines.push(outLine);
  }
  const out = outLines.join("\n");
  return out.length <= MAX_MANIFEST_BYTES ? out : null;
}

async function rewriteTagUris(tag: string, base: URL, mc: ManifestCtx): Promise<string> {
  let result = "";
  let rest = tag;
  while (true) {
    const pos = rest.indexOf("URI=");
    if (pos === -1) {
      result += rest;
      break;
    }
    const afterEq = pos + 4;
    if (afterEq >= rest.length) {
      result += rest;
      break;
    }
    const quote = rest[afterEq];
    if (quote !== '"' && quote !== "'") {
      result += rest.slice(0, afterEq);
      rest = rest.slice(afterEq);
      continue;
    }
    const valueStart = afterEq + 1;
    const tail = rest.slice(valueStart);
    const end = tail.indexOf(quote);
    if (end === -1) {
      result += rest;
      break;
    }
    const value = tail.slice(0, end);
    result += rest.slice(0, valueStart);
    const wrapped = await wrapReference(value, base, mc);
    result += wrapped ?? value;
    result += quote;
    rest = tail.slice(end + 1);
  }
  return result;
}

// ---------- handler.rs ----------

function detectManifestKind(url: string, contentType: string): "dash" | "hls" | null {
  const ct = contentType.toLowerCase();
  const clean = (url.split(/[?#]/)[0] ?? "").toLowerCase();
  if (ct.includes("dash+xml") || clean.endsWith(".mpd")) return "dash";
  if (ct.includes("mpegurl") || clean.endsWith(".m3u8")) return "hls";
  return null;
}

function sniffManifestKind(prefix: Uint8Array): "dash" | "hls" | null {
  const text = new TextDecoder().decode(prefix);
  if (text.includes("#EXTM3U")) return "hls";
  if (prefix.length >= 4) {
    // <MPD may appear after whitespace/BOM
    const head = text.slice(0, 64);
    if (head.includes("<MPD")) return "dash";
  }
  return null;
}

async function readCapped(resp: Response, cap: number): Promise<Uint8Array | null> {
  const reader = resp.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.length;
    if (total > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function upstreamFetch(url: string, headers: [string, string][], range?: string | null, ifRange?: string | null): Promise<Response> {
  const h = new Headers();
  for (const [k, v] of headers) h.set(k, v);
  if (range) h.set("range", range);
  if (ifRange) h.set("if-range", ifRange);
  // Never let Cloudflare cache video/segments.
  return fetch(url, { headers: h, redirect: "manual", cf: { cacheTtl: 0 } } as RequestInit);
}

export async function proxyGet(request: Request, sessionId: string, ctx: Ctx): Promise<Response> {
  const url = new URL(request.url);
  const uParam = url.searchParams.get("u");
  const dlParam = url.searchParams.get("dl");
  const tParam = url.searchParams.get("t");

  const session = await readSession(ctx.secret, sessionId);
  if (!session) return jsonError(404, "unknown or expired session");

  const hasOverride = uParam !== null;
  const isManifestSession = session.k === "dash" || session.k === "hls";

  // dl= only for direct-file sessions without u= override.
  let downloadName: string | null = null;
  if (dlParam !== null && (hasOverride || isManifestSession)) {
    return jsonError(400, "only direct-file streams can be downloaded");
  }
  if (dlParam !== null && !hasOverride && session.k === "file") {
    downloadName = sanitizeFilename(dlParam);
  }

  const targetUrl = hasOverride ? uParam! : session.u;
  if (hasOverride && !targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
    return jsonError(400, "invalid upstream url");
  }

  // Host allowlist OR manifest signature.
  let targetHost: string | null = null;
  try {
    targetHost = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    targetHost = null;
  }
  const hostAllowed = targetHost !== null && session.hosts.includes(targetHost);
  let sigValid = false;
  if (hasOverride && tParam) {
    sigValid = await verifyManifestUrl(ctx.secret, sessionId, targetUrl, tParam);
  }
  if (hasOverride && !hostAllowed && !sigValid) {
    return jsonError(403, "upstream host not permitted");
  }

  const isManifest = !hasOverride && isManifestSession;

  // SSRF-lite check on the initial target.
  const safeTarget = sessionUrl(targetUrl);
  if (!safeTarget) {
    return jsonError(403, "upstream url not allowed");
  }

  // Follow redirects manually, re-validating each hop (max 6 requests).
  let current = targetUrl;
  let upstream: Response | null = null;
  for (let hop = 0; hop <= 5; hop++) {
    const safe = sessionUrl(current);
    if (!safe) return jsonError(403, "upstream url not allowed");
    const headers = buildHeaders(session.h, current, session.u);
    const range = !isManifest ? request.headers.get("range") : null;
    const ifRange = request.headers.get("if-range");
    let resp: Response;
    try {
      resp = await upstreamFetch(current, headers, range, ifRange);
    } catch {
      return jsonError(502, "upstream request failed");
    }
    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get("location");
      void resp.body?.cancel();
      if (!location) return jsonError(502, "bad redirect");
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        return jsonError(502, "bad redirect");
      }
      const nextHost = (() => {
        try {
          return new URL(next).hostname.toLowerCase();
        } catch {
          return null;
        }
      })();
      if (hasOverride && nextHost !== null && !session.hosts.includes(nextHost)) {
        // Redirect to a new host is only OK if the original target was signed
        // (manifest-issued) — its segments may live on sibling CDN hosts.
        if (!sigValid) {
          return jsonError(403, "upstream host not permitted");
        }
      }
      current = next;
      continue;
    }
    if (!resp.ok) {
      return jsonError(resp.status >= 400 && resp.status < 600 ? resp.status : 502, "upstream returned an error");
    }
    upstream = resp;
    break;
  }
  if (!upstream) return jsonError(502, "too many redirects");

  const contentType = upstream.headers.get("content-type") ?? "";
  const mime = contentType.split(";")[0].trim().toLowerCase();

  if (
    downloadName !== null &&
    !(mime === "" ||
      mime.startsWith("video/") ||
      ["application/octet-stream", "binary/octet-stream", "application/x-matroska", "application/mp4"].includes(mime))
  ) {
    return jsonError(502, "server did not return a media file");
  }

  const manifestKind = isManifest
    ? session.k === "dash" ? "dash" : session.k === "hls" ? "hls" : null
    : detectManifestKind(current, contentType);

  if (manifestKind) {
    if (hasOverride && !sigValid) {
      return jsonError(403, "unlisted playlist");
    }
    if (downloadName !== null) {
      return jsonError(400, "choose a direct-file mirror");
    }
    const bytes = await readCapped(upstream, MAX_MANIFEST_BYTES);
    if (!bytes) return jsonError(502, "manifest read failed");
    const text = new TextDecoder().decode(bytes);
    const mc: ManifestCtx = {
      proxyPath: `/v/${sessionId}`,
      sessionId,
      secret: ctx.secret,
    };
    const rewritten =
      manifestKind === "dash"
        ? await rewriteMpd(text, current, mc)
        : await rewriteM3u8(text, current, mc);
    if (!rewritten) return jsonError(502, "invalid or oversized manifest");
    return new Response(rewritten, {
      status: 200,
      headers: {
        "content-type": manifestKind === "dash" ? "application/dash+xml" : "application/vnd.apple.mpegurl",
        "cache-control": "no-store",
      },
    });
  }

  // Peek at first bytes for playlists served as octet-stream.
  const reader = upstream.body?.getReader();
  if (!reader) {
    return new Response(upstream.body, { status: upstream.status, headers: passthroughHeaders(upstream) });
  }
  const held: Uint8Array[] = [];
  let prefixLen = 0;
  const prefixParts: number[] = [];
  while (prefixLen < 512 && held.length < 64) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    held.push(value);
    const take = Math.min(512 - prefixLen, value.length);
    for (let i = 0; i < take; i++) prefixParts.push(value[i]);
    prefixLen += take;
    if (prefixLen >= 512) break;
  }

  const sniffed = sniffManifestKind(new Uint8Array(prefixParts));
  if (sniffed) {
    if (hasOverride && !sigValid) {
      return jsonError(403, "unlisted playlist");
    }
    if (downloadName !== null) {
      return jsonError(400, "choose a direct-file mirror");
    }
    const allChunks: Uint8Array[] = [...held];
    let total = held.reduce((n, c) => n + c.length, 0);
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > MAX_MANIFEST_BYTES) return jsonError(502, "manifest too large");
      allChunks.push(value);
    }
    const body = new Uint8Array(total);
    let off = 0;
    for (const c of allChunks) {
      body.set(c, off);
      off += c.length;
    }
    const text = new TextDecoder().decode(body);
    const mc: ManifestCtx = { proxyPath: `/v/${sessionId}`, sessionId, secret: ctx.secret };
    const rewritten =
      sniffed === "dash" ? await rewriteMpd(text, current, mc) : await rewriteM3u8(text, current, mc);
    if (!rewritten) return jsonError(502, "invalid or oversized manifest");
    return new Response(rewritten, {
      status: 200,
      headers: {
        "content-type": sniffed === "dash" ? "application/dash+xml" : "application/vnd.apple.mpegurl",
        "cache-control": "no-store",
      },
    });
  }

  // Plain media stream: re-emit held chunks then the rest.
  const headers = passthroughHeaders(upstream);
  if (!headers.has("content-type")) {
    const clean = current.split(/[?#]/)[0];
    const extMime =
      /\.(mp4|m4v)$/i.test(clean) ? "video/mp4"
      : /\.webm$/i.test(clean) ? "video/webm"
      : /\.mkv$/i.test(clean) ? "video/x-matroska"
      : /\.srt$/i.test(clean) ? "application/x-subrip"
      : /\.vtt$/i.test(clean) ? "text/vtt"
      : "application/octet-stream";
    headers.set("content-type", extMime);
  }

  // Downgrade active content types.
  const servedCt = (headers.get("content-type") ?? "").toLowerCase();
  const ACTIVE = ["text/html", "application/xhtml", "image/svg", "text/xml", "application/xml", "text/javascript", "application/javascript"];
  if (ACTIVE.some((t) => servedCt.startsWith(t)) || servedCt.endsWith("+xml")) {
    headers.set("content-type", "application/octet-stream");
  }

  if (downloadName !== null) {
    const ext = mediaExtension(current, mime);
    const filename = downloadName.toLowerCase().endsWith(`.${ext}`) ? downloadName : `${downloadName}.${ext}`;
    headers.set("content-disposition", `attachment; filename="${filename}"`);
    headers.set("content-type", "application/octet-stream");
  }

  // Rebuild stream: held chunks up front, then pull()-driven reads so a slow
  // client applies backpressure instead of buffering the whole file in memory.
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of held) controller.enqueue(c);
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else if (value) controller.enqueue(value);
      } catch (e) {
        controller.error(e);
      }
    },
    cancel() {
      void reader.cancel();
    },
  });

  return new Response(stream, {
    status: upstream.status,
    headers,
  });
}

function passthroughHeaders(upstream: Response): Headers {
  const h = new Headers();
  for (const name of [
    "content-type", "content-length", "content-range", "accept-ranges",
    "etag", "last-modified",
  ]) {
    const v = upstream.headers.get(name);
    if (v) h.set(name, v);
  }
  return h;
}
