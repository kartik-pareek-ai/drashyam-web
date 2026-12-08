// Drishyam CDN proxy — Cloudflare Worker.
//
// MovieBox's API (api*.aoneroom.com) blocks Cloudflare Workers egress (440),
// so this Worker does NOT call the provider API. The Rust backend on Render
// keeps serving JSON API endpoints and mints signed session tokens (same
// HMAC scheme as sessions.ts); this Worker only proxies video manifests,
// segments, subtitles and downloads — the bytes that would otherwise burn
// Render's 5GB/month bandwidth.
//
// Routes:
//   GET /v/{session}          -> session media/manifest (rewritten for dash/hls)
//   GET /v/{session}?u=<url>  -> allowlisted upstream override (segments, subs)
//   GET /v/{session}?dl=<name>-> attachment download (file kind only)
//   GET /api/health           -> liveness

import { proxyGet } from "./proxy";

export interface Env {
  SESSION_SECRET: string;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    let res: Response;
    const isProxy = path.startsWith("/v/");

    try {
      if (path === "/api/health" && request.method === "GET") {
        res = json({ ok: true, service: "drishyam-cdn" });
      } else if (isProxy && request.method === "GET") {
        const sessionId = path.slice("/v/".length);
        res = await proxyGet(request, sessionId, { secret: env.SESSION_SECRET });
      } else {
        res = json({ error: "not found" }, 404);
      }
    } catch (e) {
      console.error("unhandled", e);
      res = json({ error: "internal error" }, 500);
    }

    // Video/subtitle fetches come from the pages.dev origin via dash.js/hls.js
    // fetch() — CORS is mandatory. Content is public media; no credentials.
    const headers = new Headers(res.headers);
    headers.set("access-control-allow-origin", "*");
    headers.set("x-content-type-options", "nosniff");
    if (isProxy) headers.set("content-security-policy", "sandbox");
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
  },
};
