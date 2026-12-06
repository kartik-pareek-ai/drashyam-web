# DRASHYAM Web

A MovieBox-style streaming web app — browse, search and watch movies and TV
shows with quality, audio-track and subtitle pickers. Built by Kartik Pareek.

## About

DRASHYAM Web is a two-tier application:

- **Backend** (`backend/`) — a Rust Axum API that wraps the `drashyam` crate
  (MovieBox catalog provider). It exposes catalog endpoints, creates play
  sessions, proxies stream segments and rewrites DASH/HLS manifests so playback
  works in the browser.
- **Frontend** (`frontend/`) — a Next.js (App Router, TypeScript, Tailwind CSS)
  single-page experience: homepage shelves, full-text search, title details
  with season/episode and dub pickers, a watch page with dash.js/hls.js player,
  favorites, and watch history.

Watch history, playback progress and favorites are all stored in the
**user's browser** (localStorage), so each viewer's data stays private to
their device and survives backend restarts. The backend keeps no per-user
state.

The app does not host, upload or store any video content — all metadata and
streams come from third-party providers at request time.

## Layout

```
backend/   Rust Axum API — src/api (REST), src/proxy (stream proxy + manifest rewrite)
frontend/  Next.js (App Router, TypeScript, Tailwind)
docs/      Architecture notes
```

## Requirements

- Rust 1.85+ (edition 2021, uses `let ... else`)
- Node.js 20+ / npm

## Backend

```bash
cd backend
cp .env.example .env   # optional, defaults are fine for local dev
cargo run --release
```

Listens on `PORT` (default `8080`).

The `drashyam` crate is pulled from GitHub as a git dependency
(`kartik-pareek-ai/drashyam`, branch `main`).

### Environment variables

| Variable | Purpose |
| -------- | ------- |
| `PORT` | Listen port (default `8080`) |
| `CORS_ORIGINS` | Comma-separated allowed origins; empty = HTTP localhost and loopback origins only |
| `DRASHYAM_TRUST_PROXY` | `1`/`true` when behind a reverse proxy — rate limiting then uses `X-Forwarded-For` |
| `DRASHYAM_TRUSTED_PROXIES` | Comma-separated proxy IPs allowed to supply `X-Forwarded-For`; unset = any loopback/private peer |

### API surface

| Method | Path | Purpose |
| ------ | ---- | ------- |
| GET | `/api/health` | liveness |
| GET | `/api/providers` | enabled provider list |
| GET | `/api/homepage` | homepage shelves |
| GET | `/api/search?q=&provider=&page=` | search results |
| GET | `/api/suggest?q=` | search suggestions |
| GET | `/api/details?provider=&id=` | title details |
| GET | `/api/streams?provider=&id=&season=&episode=` | streamable releases |
| POST | `/api/play` | create play session |
| GET | `/api/subtitles?...` | external captions |
| GET | `/api/poster?url=` | poster image proxy |
| ANY | `/api/proxy/{session}` | stream proxy (headers forwarded, manifests rewritten) |

## Frontend

```bash
cd frontend
npm install
npm run dev        # http://localhost:3000
```

Set `NEXT_PUBLIC_API_BASE` if the backend is not on `http://localhost:8080`.

## Streaming notes

- DASH manifests are fetched through `/api/proxy/...` and rewritten so segment
  URLs route back through the proxy (provider headers/UA/cookies preserved,
  credentials never sent over cleartext HTTP).
<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:3db9f977c1ad976f23da71cd003c9ffb4c39da46d6eeeee6700deea67944384b -->

- HLS/native playback supported via hls.js and Safari native HLS.
- To download a movie or the selected episode, choose **Download from file mirror**
  on its details page when a file mirror is available. Direct-file playback also
  has a Download button. The proxy streams the original container without saving
  the movie on the server. Manifest-only releases can be watched but cannot be
  downloaded as one playable file here. Server-side remuxing is not configured
  on the shared 512 MB instance; try a file mirror or another provider.
- The public web service exposes MovieBox, 4KHDHub and Dramachi. The BDIX
  providers need network access this deployment cannot rely on.

<!-- /coderabbit-ai-generated:v1 -->

## Security notes

- SSRF guard on the proxy and poster endpoints: scheme/credential checks, DNS
  resolution, private/metadata IP rejection, per-hop redirect validation, and
  the resolved IPs are pinned into the HTTP client (DNS-rebinding safe).
- Per-IP fixed-window rate limits per traffic class (API / proxy / static);
  proxy-aware via `DRASHYAM_TRUST_PROXY` + `DRASHYAM_TRUSTED_PROXIES`.
- Baseline security headers on every response; proxied content served under a
  CSP sandbox with active-content downgrade.

## License

Private — all rights reserved.
