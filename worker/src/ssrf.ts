// SSRF guard port of backend/src/ssrf.rs.
//
// Workers cannot do raw DNS/socket pinning, but they CAN do DNS-over-HTTPS via
// fetch and Cloudflare's edge cannot route to private IPs anyway. We keep the
// same policy: scheme allowlist, no embedded credentials, internal hostname
// blocklist, literal-IP block, and DoH resolution rejecting any private answer.
// Results are cached per-isolate to keep per-segment overhead near zero.

const BLOCKED_HOSTS = new Set([
  "localhost",
  "metadata.google.internal",
  "instance-data",
]);

function isInternalHostname(host: string): boolean {
  return (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  );
}

function isBlockedIPv4(o: number[]): boolean {
  const [a, b] = o;
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local / metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && o[2] === 0) || // IETF
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && o[2] === 100) || // TEST-NET-2
    (a === 203 && b === 0 && o[2] === 113) || // TEST-NET-3
    a >= 224 // multicast + reserved (incl. 240/4)
  );
}

function ipv4FromMapped(v6: string): number[] | null {
  // ::ffff:a.b.c.d or ::ffff:hex:hex
  const m = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (m) return m[1].split(".").map(Number);
  const h = v6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (h) {
    const hi = parseInt(h[1], 16), lo = parseInt(h[2], 16);
    return [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255];
  }
  return null;
}

function isBlockedIPv6(addr: string): boolean {
  const a = addr.toLowerCase();
  if (a === "::" || a === "::1") return true;
  const mapped = ipv4FromMapped(a);
  if (mapped) return isBlockedIPv4(mapped);
  // Unique-local fc00::/7, link-local fe80::/10
  if (/^f[cd]/.test(a) || /^fe[89ab]/.test(a)) return true;
  // Non-global unicast: first hextet must be 2xxx (2000::/3)
  const first = parseInt(a.split(":")[0] || "0", 16);
  if (!Number.isFinite(first) || (first & 0xe000) !== 0x2000) return true;
  if (first === 0x2001 && /^(db8|0|1):/i.test(a.replace(/^0+/, "0"))) {
    // 2001::/23 special ranges incl. documentation 2001:db8::/32
    const seg2 = parseInt(a.split(":")[1] || "0", 16);
    if (seg2 === 0xdb8 || seg2 === 0) return true;
  }
  if (first === 0x2002) return true; // 6to4
  return false;
}

export function isBlockedIpLiteral(host: string): boolean {
  // IPv6 literal arrives without brackets in URL.hostname on Workers? Keep both.
  const h = host.replace(/^\[|\]$/g, "");
  if (h.includes(":")) return isBlockedIPv6(h);
  const parts = h.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) {
    return false; // not an IPv4 literal
  }
  return isBlockedIPv4(parts.map(Number));
}

// ---- DoH-based resolution check ----

interface DohAnswer {
  type: number;
  data: string;
}

const dohCache = new Map<string, { ok: boolean; ts: number }>();
const DOH_TTL_MS = 10 * 60 * 1000;

async function resolvesPublic(host: string): Promise<boolean> {
  const cached = dohCache.get(host);
  if (cached && Date.now() - cached.ts < DOH_TTL_MS) return cached.ok;
  let ok = false;
  try {
    const resp = await fetch(
      `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
      { headers: { accept: "application/dns-json" } },
    );
    if (resp.ok) {
      const json = (await resp.json()) as { Answer?: DohAnswer[] };
      const answers = (json.Answer ?? []).filter((a) => a.type === 1 || a.type === 28);
      // AAAA answers may exist without A — check both record types.
      ok = answers.length > 0 && answers.every((a) => {
        if (a.type === 1) {
          const o = a.data.split(".").map(Number);
          return o.length === 4 && !isBlockedIPv4(o);
        }
        return !isBlockedIPv6(a.data);
      });
      if (answers.length === 0) ok = false;
    }
  } catch {
    ok = false;
  }
  if (dohCache.size > 512) dohCache.clear();
  dohCache.set(host, { ok, ts: Date.now() });
  return ok;
}

export interface SafeUrl {
  url: URL;
  host: string;
}

// Full guard for caller-supplied URLs (poster endpoint): scheme, credentials,
// internal names, literal IPs, and DoH-verified public resolution.
export async function publicUrl(raw: string): Promise<SafeUrl | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.includes("..") || isInternalHostname(host)) return null;
  if (isBlockedIpLiteral(host)) return null;
  // Domain names: require DoH to return only public addresses.
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host) && !host.includes(":")) {
    if (!(await resolvesPublic(host))) return null;
  }
  return { url, host };
}

// Lighter guard for session-registered upstreams (proxy): the host came from
// MovieBox or a manifest we already fetched, so literal/internal checks suffice
// — Cloudflare's edge cannot reach private space regardless.
export function sessionUrl(raw: string): SafeUrl | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host.includes("..") || isInternalHostname(host)) return null;
  if (isBlockedIpLiteral(host)) return null;
  return { url, host };
}
