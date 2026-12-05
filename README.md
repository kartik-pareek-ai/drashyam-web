# DRASHYAM Web

Web streaming frontend for the DRASHYAM media catalog. Axum backend wraps the
`drashyam` Rust crate; Next.js frontend serves browse, search, details,
streaming (DASH/HLS via dash.js/hls.js), subtitles, downloads, history and
favorites.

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

Listens on `PORT` (default `8080`). Data files (history, favorites, downloads)
live under `DATA_DIR` (default `./data`).

The `drashyam` crate is pulled from GitHub as a git dependency
(`kartik-pareek-ai/drashyam`, branch `main`).

### API surface

| Method | Path | Purpose |
| ------ | ---- | ------- |
| GET | `/api/health` | liveness |
| GET | `/api/homepage` | homepage shelves |
| GET | `/api/search?q=&provider=&page=` | search suggestions / results |
| GET | `/api/details?provider=&id=` | title details |
| GET | `/api/streams?provider=&id=&season=&episode=` | streamable releases |
| POST | `/api/play` | create play session |
| GET | `/api/play/{id}` | poll session state |
| GET | `/api/subtitles?...` | external captions |
| GET | `/api/poster?url=` | poster image proxy |
| GET | `/api/providers` | enabled provider list |
| GET/POST/DELETE | `/api/history[...]` | watch history |
| GET/POST/DELETE | `/api/favorites[...]` | favorites |
| GET/POST/DELETE | `/api/downloads[...]` | download jobs |
| ANY | `/proxy/{url}` | stream proxy (headers forwarded, manifest rewritten) |

## Frontend

```bash
cd frontend
npm install
npm run dev        # http://localhost:3000
```

Set `NEXT_PUBLIC_API_BASE` if the backend is not on `http://localhost:8080`.

## Streaming notes

- DASH manifests are fetched through `/proxy/...` and rewritten so segment
  URLs route back through the proxy (provider headers/UA preserved).
- HLS/native playback supported via hls.js and Safari native HLS.
- Downloads run server-side via `drashyam::download` with resume support.

## License

Private — all rights reserved.
