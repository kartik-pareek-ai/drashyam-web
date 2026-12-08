# drishyam-api — Cloudflare Worker (CDN proxy)

Serves video bytes for drashyam-web so they never touch the Render backend's
5 GB/month bandwidth. It does **not** call the MovieBox API — that host blocks
Cloudflare Workers egress (HTTP 440). The Rust backend mints signed session
tokens; this Worker only verifies them and proxies.

## Routes

- `GET /v/{session}` — session media; DASH/HLS manifests are rewritten so
  every inner URL routes back through `/v/` with an HMAC `t` token.
- `GET /v/{session}?u=<url>` — allowlisted upstream override (segments,
  subtitles). Host must be in the session's allowlist or carry a valid `t`.
- `GET /v/{session}?dl=<name>` — attachment download (file sessions only).
- `GET /api/health` — liveness.

## Deploy

```bash
cd worker
npm install
npx wrangler login            # one-time, opens browser — free account, no card
openssl rand -hex 32          # or any 32+ byte random string
npx wrangler secret put SESSION_SECRET   # paste the value
npx wrangler deploy           # prints https://drishyam-api.<sub>.workers.dev
```

Then on the **Render dashboard** set env vars on the `drashyam` service:

- `CDN_PROXY_BASE` = the workers.dev URL above (no trailing slash)
- `CDN_PROXY_SECRET` = the **same** value given to `SESSION_SECRET`

Restart the Render service. `/api/play` responses will then include
`cdn_url`, and the frontend streams video through the Worker automatically
(falling back to the Render proxy if the Worker path fails).

## Notes

- Session tokens are stateless HMAC-SHA256 — see `src/sessions.ts`; the Rust
  side (`backend/src/cdn.rs`) must stay byte-compatible.
- Sessions expire after 6 h. `u=` hosts are allowlisted per session.
- Responses are never cached (`cacheTtl: 0`) and carry `ACAO: *` so
  dash.js/hls.js can fetch cross-origin.
