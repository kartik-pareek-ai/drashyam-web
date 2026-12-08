// Stateless proxy sessions for Workers: the Rust backend keeps sessions in a
// HashMap, but Worker isolates are ephemeral — so the session payload is
// embedded in the session_id itself, signed with HMAC-SHA256.
//
// session_id = base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, payload))
//
// Manifest-issued URLs carry an extra `t` param = HMAC(secret, session_id|url)
// which replaces the Rust `issued_reference` set: only URLs we emitted inside a
// rewritten manifest can be fetched back as playlists.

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
  const sig = await hmacSha256(secret, json);
  return `${b64uEncode(json)}.${b64uEncode(sig)}`;
}

export async function readSession(secret: string, sessionId: string): Promise<SessionPayload | null> {
  const dot = sessionId.lastIndexOf(".");
  if (dot <= 0) return null;
  const payloadPart = sessionId.slice(0, dot);
  const sigPart = sessionId.slice(dot + 1);
  let json: string;
  try {
    json = new TextDecoder().decode(b64uDecode(payloadPart));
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
  try {
    const payload = JSON.parse(json) as SessionPayload;
    if (!payload.u || !Array.isArray(payload.h) || !Array.isArray(payload.hosts)) return null;
    if (typeof payload.e !== "number" || payload.e < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// Signature for a manifest-issued URL: proves this exact URL was emitted by a
// manifest we rewrote for this session (replaces Rust's issued_reference set).
export async function signManifestUrl(secret: string, sessionId: string, upstreamUrl: string): Promise<string> {
  const sig = await hmacSha256(secret, `${sessionId}|${upstreamUrl}`);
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
