// Stateless proxy sessions for Workers: the Rust backend keeps sessions in a
// HashMap, but Worker isolates are ephemeral — so the session payload is
// embedded in the session_id itself.
//
// v2 format (current): "v2." + base64url(12-byte IV) + "." + base64url(AES-256-GCM ciphertext).
//   Key = SHA-256(SESSION_SECRET). The payload carries the upstream URL and
//   playback headers (incl. CDN cookies), so it is encrypted, not just signed —
//   a leaked watch link must not disclose them. Must stay byte-compatible with
//   backend/src/cdn.rs.
//
// Legacy format (read-only, for sessions minted before the v2 rollout):
//   base64url(JSON) + "." + base64url(HMAC-SHA256(secret, JSON)).
//
// Manifest-issued URLs carry an extra `t` param = HMAC(secret, session_id|origin)
// which replaces the Rust `issued_reference` set: only URLs on origins a
// rewritten manifest pointed at can be fetched back as playlists/segments.
// Origin scope survives DASH $...$ substitution anywhere in the path.

export interface SessionPayload {
  /** upstream URL (session's own media/manifest) */
  u: string;
  /** stored headers as [name, value] pairs */
  h: [string, string][];
  /** allowed hosts for `u=` overrides (session host + subtitle hosts) */
  hosts: string[];
  /** stream kind: "file" | "dash" | "hls" */
  k: "file" | "dash" | "hls";
  /** expiry, epoch seconds */
  e: number;
}

const SESSION_TTL_SECONDS = 6 * 3600;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function b64uEncode(data: string | Uint8Array): string {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64uDecode(s: string): Uint8Array {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

async function hmacSha256(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return new Uint8Array(sig);
}

async function aesKey(secret: string, usages: ("encrypt" | "decrypt")[]): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, usages);
}

function hostOf(raw: string): string | null {
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    // DASH template tokens can break URL parsing — fall back like url_host().
    const rest = raw.split("://")[1];
    if (!rest) return null;
    const authority = rest.split(/[/?#]/)[0];
    const host = authority.split("@").pop()!.split(":")[0];
    return host ? host.toLowerCase() : null;
  }
}

export function detectStreamKind(url: string): "file" | "dash" | "hls" {
  const clean = (url.split(/[?#]/)[0] ?? url).toLowerCase();
  if (clean.endsWith(".mpd") || clean.includes("/dash/")) return "dash";
  if (clean.endsWith(".m3u8") || clean.includes(".m3u8?")) return "hls";
  return "file";
}

export async function createSession(
  secret: string,
  url: string,
  headers: [string, string][],
  extraHosts: string[] = [],
): Promise<string> {
  const hosts = new Set<string>();
  const h = hostOf(url);
  if (h) hosts.add(h);
  for (const host of extraHosts) hosts.add(host.toLowerCase());
  const payload: SessionPayload = {
    u: url,
    h: headers,
    hosts: [...hosts].slice(0, 128),
    k: detectStreamKind(url),
    e: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const json = JSON.stringify(payload);
  const key = await aesKey(secret, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(json));
  return `v2.${b64uEncode(iv)}.${b64uEncode(new Uint8Array(ct))}`;
}

function parsePayload(json: string): SessionPayload | null {
  try {
    const payload = JSON.parse(json) as SessionPayload;
    if (!payload.u || !Array.isArray(payload.h) || !Array.isArray(payload.hosts)) return null;
    if (typeof payload.e !== "number" || payload.e < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function readSession(secret: string, sessionId: string): Promise<SessionPayload | null> {
  if (sessionId.startsWith("v2.")) {
    const parts = sessionId.split(".");
    if (parts.length !== 3) return null;
    let key: CryptoKey;
    try {
      key = await aesKey(secret, ["decrypt"]);
    } catch {
      return null;
    }
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: b64uDecode(parts[1]) as BufferSource },
        key,
        b64uDecode(parts[2]) as BufferSource,
      );
    } catch {
      return null;
    }
    return parsePayload(decoder.decode(plain));
  }

  // Legacy HMAC-signed format.
  const dot = sessionId.lastIndexOf(".");
  if (dot <= 0) return null;
  const payloadPart = sessionId.slice(0, dot);
  const sigPart = sessionId.slice(dot + 1);
  let json: string;
  try {
    json = decoder.decode(b64uDecode(payloadPart));
  } catch {
    return null;
  }
  let expected: Uint8Array;
  try {
    expected = await hmacSha256(secret, json);
  } catch {
    return null;
  }
  let given: Uint8Array;
  try {
    given = b64uDecode(sigPart);
  } catch {
    return null;
  }
  if (given.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= given[i] ^ expected[i];
  if (diff !== 0) return null;
  return parsePayload(json);
}

// Authorization scope for a manifest-issued URL: the origin
// (scheme://host[:port]). DASH players may substitute $...$ template tokens
// anywhere in the path — filename, root-level file, or even a directory
// component — and the verifier only ever sees the substituted URL, so no
// path-derived scope survives in general. The origin is the only stable
// scope; it matches how the Rust proxy treats manifest-discovered hosts.
// Upstream per-URL signatures still guard the actual content.
function urlScope(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  return `${u.protocol}//${u.host}`;
}

function manifestMaterial(sessionId: string, upstreamUrl: string): string {
  const scope = urlScope(upstreamUrl);
  return scope ? `${sessionId}|s|${scope}` : `${sessionId}|u|${upstreamUrl}`;
}

// Signature for a manifest-issued URL: proves this URL lives under a directory
// a rewritten manifest pointed at for this session.
export async function signManifestUrl(secret: string, sessionId: string, upstreamUrl: string): Promise<string> {
  const sig = await hmacSha256(secret, manifestMaterial(sessionId, upstreamUrl));
  return b64uEncode(sig);
}

export async function verifyManifestUrl(
  secret: string,
  sessionId: string,
  upstreamUrl: string,
  token: string,
): Promise<boolean> {
  const expected = await signManifestUrl(secret, sessionId, upstreamUrl);
  return expected === token;
}
