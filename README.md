# SONIX VIDEO

Independent Stremio live TV video addon (`org.stremio.sonix.video`) with country catalogs, metadata, EPG support (Italy), and a built-in auto-renewing HLS proxy (`No-Freeze`).

Repository: `https://github.com/kyanik010/SONIX-VIDEO-addons` (branch: `main`)

> **Strict Separation Notice:** SONIX VIDEO is completely independent from the separate SONIX AUDIO addon (`kyanik010/Sonix-addons`, branch `Sonix-only-audio`). It uses its own manifest ID (`org.stremio.sonix.video`), catalog/item prefix (`snxvid_`), and deployment target (`sonix-video-docker`). It rejects legacy/audio addon IDs.

## Features

- Independent Stremio manifest (`org.stremio.sonix.video`, resource types: `tv`, `catalog`, `meta`, `stream`).
- 15 country catalogs with search, fuzzy matching (Levenshtein), pagination (`skip`), and genre filters.
- Deduplicated channel entries grouped by normalized channel name.
- Built-in `No-Freeze` HLS proxy with:
  - Master and variant playlist rewriting
  - `#EXT-X-KEY`, `#EXT-X-MAP`, and segment proxying with query parameter preservation
  - Per-session cookie/header isolation and safe redirect handling
  - Automatic session renewal on token expiry (bounded retries)
- Optional external MediaFlow / EasyProxy support via configuration path (`cfg-...`).
- EPG guide support for Italy (configurable via `EPG_URL` or disabled via `VAVOO_DISABLE_EPG=1`).
- Graceful shutdown on `SIGTERM` and `SIGINT`, plus `/health` endpoint.

## Supported Countries

Italy, United Kingdom, France, Germany, Portugal, Spain, Albania, Turkey, Netherlands, Arabia, Balkans, Russia, Romania, Poland, Bulgaria.

## Disclaimer

Channels are not generated or hosted by this project; they are resolved dynamically from public third-party sources. Availability, geo-restrictions, and latency depend on those upstream services and the viewer's network.

## Requirements

- Node.js `>= 20`
- npm (with `package-lock.json` kept in sync for reproducible `npm ci`)

## Local Build & Run

```bash
npm ci
npm run typecheck
npm run build
PORT=7019 npm start
```

Open in Stremio:

- Manifest: `http://localhost:7019/manifest.json`
- Country filter example: `http://localhost:7019/cfg-it-uk-fr/manifest.json`
- Exclude example: `http://localhost:7019/cfg-it-uk-fr-ex-de-pt/manifest.json`
- Query example: `http://localhost:7019/manifest.json?include=it,uk&exclude=de`
- Landing / configure UI: `http://localhost:7019/configure`

## Testing

```bash
npm test
```

Tests verify:
- Request header sanitization and `behaviorHints`
- HLS proxy rewriting (`Master -> Variant`, `#EXT-X-KEY`, `#EXT-X-MAP`, segments, cookies, redirects)
- Session renewal on HTTP 401 and bounded retries
- Cross-user and cross-origin cookie/header isolation
- Manifest identity, catalog/meta/stream endpoints, and strict audio ID rejection
- SSRF/URL validation and security hardening

## Docker

Build and run with the included multi-stage `Dockerfile`:

```bash
docker build -t sonix-video .
docker run -p 5000:5000 -e PORT=5000 sonix-video
```

The container listens on `0.0.0.0:${PORT}` (default `5000`), runs as the non-root `node` user, uses `npm ci`, and includes a `HEALTHCHECK` against `/health`.

## Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | HTTP listen port | `7019` (`5000` in Docker) |
| `PUBLIC_URL` / `BASE_URL` | Optional public base URL for generated manifest/proxy links | Detected from request headers |
| `VAVOO_DEBUG` | Enable verbose debug logs (`0` to disable) | enabled |
| `VAVOO_BOOT_REFRESH` | Refresh catalogs on startup (`0` to disable) | `1` |
| `VAVOO_SCHEDULE_REFRESH` | Daily catalog refresh at 02:00 Europe/Rome (`0` to disable) | `1` |
| `VAVOO_DISABLE_EPG` | Disable XMLTV EPG fetching (`1` to disable) | `0` |
| `EPG_URL` | Optional custom XMLTV EPG feed URL | built-in default |
| `PROXY_ENABLED` | Enable global external proxy (`1`/`true`) | `false` |
| `PROXY_BASE_URL` | External proxy base URL (when `PROXY_ENABLED=1`) | empty |
| `PROXY_PASSWORD` | External proxy password (keep in secrets, never commit) | empty |

## BeamUp Deployment

Configured target in `beamup.json`:
- Project name: `sonix-video-docker`
- Host: `a.baby-beamup.club`

Automatic deployment in `.github/workflows/beamup.yaml` is intentionally **locked (`if: false`)** until the dedicated video BeamUp project, host, and `SSH_PRIVATE_KEY` secret are confirmed separate from SONIX AUDIO.

## Main Endpoints

- `GET /manifest.json`, `GET /cfg-:cfg/manifest.json`, `GET /:cfg/manifest.json`
- `GET /catalog/tv/:id.json`
- `GET /meta/tv/:id.json`
- `GET /stream/tv/:id.json`
- `GET /live/manifest.m3u8?url=...`
- `GET /live/proxy/:sid/:rid/:file`
- `GET /configure`
- `GET /health`
- `GET /cache/status`, `GET /epg/status`, `GET /epg/lookup?name=...`
