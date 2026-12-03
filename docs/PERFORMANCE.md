# Slow-Connection Performance Audit & Optimization Ideas

**Status:** audit & ideas logged on 2026-12-03. Not yet scheduled or implemented.

## 1. Baseline measurements (`apps/web/.next`)

Measured against the production Next.js build (`apps/web/.next/server/app/*.html` and `apps/web/.next/static/chunks/`):

| Route              | Scripts/CSS |        Raw |     Gzip |   Brotli |
| ------------------ | ----------: | ---------: | -------: | -------: |
| `/` (`index.html`) |    14 files | 4,329.8 KB | 781.9 KB | 463.3 KB |
| `/departures`      |    14 files | 4,319.7 KB | 778.8 KB | 460.8 KB |
| `/alerts`          |    14 files | 4,314.6 KB | 777.6 KB | 459.7 KB |
| `/sync`            |    14 files | 4,307.5 KB | 775.4 KB | 457.7 KB |
| `/stations`        |    14 files | 4,301.9 KB | 773.5 KB | 456.0 KB |
| `/privacy`         |    14 files | 4,296.1 KB | 771.8 KB | 454.5 KB |
| `/map`             |    16 files | 4,477.2 KB | 808.1 KB | 483.9 KB |

Largest chunks & `/map` static assets:

| File / Asset                          |        Raw |      Gzip |    Brotli | Contents                                       |
| ------------------------------------- | ---------: | --------: | --------: | ---------------------------------------------- |
| `1vcngh6jz02is.js`                    | 2,359.9 KB |  214.4 KB |  111.4 KB | `@tidebound/bart-data` (`timetable.json`)      |
| `19vymf1mn73--.js`                    | 1,080.6 KB |  297.0 KB |  241.1 KB | `maplibre-gl` (map only, dynamically imported) |
| `15nv1wlk2054l.js`                    |   798.5 KB |  250.7 KB |   88.1 KB | `@tidebound/bart-data` (`shapes.json`)         |
| `3k0o-4d6gxlzf.js`                    |   350.7 KB |   67.4 KB |   48.8 KB | `fares.json` + `socket.io-client` + `zod`      |
| Runtime / Next.js chunks (4 files)    |  ~670.9 KB | ~211.7 KB | ~181.8 KB | `react-dom`, Next App Router, shared runtime   |
| `public/map/maplibre-gl-worker.mjs`   |   543.6 KB |         — |         — | MapLibre web worker                            |
| `public/map/fonts/Manrope-*.ttf` (×2) |   191.6 KB |         — |         — | Full-Unicode TTF fonts (95.8 KB each)          |

### Root cause of global bundle bloat

[`apps/web/src/app/layout.tsx`](../apps/web/src/app/layout.tsx) mounts `LiveDataProvider` → [`apps/web/src/lib/api.ts`](../apps/web/src/lib/api.ts) → [`apps/web/src/lib/bart-static.ts`](../apps/web/src/lib/bart-static.ts), which imports `{ fares, lines, stations }` from `@tidebound/bart-data`.

Because [`packages/bart-data/src/index.ts`](../packages/bart-data/src/index.ts) eagerly imports all 7 generated JSON files (`timetable.json`, `shapes.json`, `fares.json`, `stations.json`, `transfers.json`, `lines.json`, `meta.json`) plus `zod`, and [`packages/bart-data/package.json`](../packages/bart-data/package.json) has no subpath exports or `"sideEffects": false`, bundlers pull **3.16 MB of unused `timetable.json` + `shapes.json`** into every page's initial JS bundle and `JSON.parse()` it on the main thread before hydration.

---

## 2. Optimization ideas

### Tier 1 — Highest impact (bundle & network fundamentals)

1. **Split `@tidebound/bart-data` into subpath exports + `"sideEffects": false`**
   - Expose granular entrypoints in [`packages/bart-data/package.json`](../packages/bart-data/package.json): `@tidebound/bart-data/stations` (`stations.json` + `lines.json` = 38.1 KB raw), `@tidebound/bart-data/fares`, `@tidebound/bart-data/timetable`, `@tidebound/bart-data/shapes`, and `@tidebound/bart-data/schemas`.
   - [`apps/web/src/lib/bart-static.ts`](../apps/web/src/lib/bart-static.ts) only needs stations and lines up front; `fares.json` (321.7 KB) can be loaded lazily when planning trips or expanding fare breakdowns; `timetable.json` stays server-only until background-cached by the offline service worker ([`OFFLINE.md`](OFFLINE.md)); `shapes.json` (798.3 KB) is never needed in the browser since the map uses the 35.5 KB [`apps/web/src/generated/map-geo.ts`](../apps/web/src/generated/map-geo.ts).
   - **Impact:** Removes ~3.5 MB raw (~530 KB gzip / ~250 KB brotli) from initial load on every route and eliminates ~80% of client JS parse/eval work.

2. **Lazy-load `socket.io-client` and split `SAMPLE_DATA_ONLY` out of `mock-data.ts`**
   - [`apps/web/src/lib/realtime.ts`](../apps/web/src/lib/realtime.ts) statically imports `socket.io-client` and is pulled into `RootLayout` via [`apps/web/src/lib/live-data.tsx`](../apps/web/src/lib/live-data.tsx), even though sockets are only used for Train Sync and active train-follow / stop-alarm subscriptions. Switching to dynamic `import("socket.io-client")` inside `getRealtimeSocket()` removes it from initial load on normal routes.
   - [`apps/web/src/lib/mock-data.ts`](../apps/web/src/lib/mock-data.ts) is 1,694 lines imported merely to read `SAMPLE_DATA_ONLY`. Moving `SAMPLE_DATA_ONLY` into a small module lets production bundles tree-shake fixture data cleanly.

3. **Fix the slow-connection polling abort loop in `live-data.tsx`**
   - In [`apps/web/src/lib/live-data.tsx`](../apps/web/src/lib/live-data.tsx), `useLiveDepartures` (15s interval) and `useLiveTrains` (10s interval) use `setInterval` and call `controller?.abort()` at the start of every tick.
   - On a slow or high-latency cellular link where a response takes longer than 10–15s, the interval cancels the in-flight request before it completes and restarts from scratch repeatedly.
   - **Fix:** Replace `setInterval` with chained `setTimeout` scheduled _after_ the previous request settles, with exponential backoff on network errors and immediate refresh on `online` / `visibilitychange`.

4. **Backend HTTP compression, `ETag`/`304`, and CORS preflight caching**
   - [`apps/backend/src/app.ts`](../apps/backend/src/app.ts) currently serves uncompressed JSON with `cors({ origin: ... })` (no `maxAge`) and no conditional caching headers, while [`apps/web/src/lib/api.ts`](../apps/web/src/lib/api.ts) passes `cache: "no-store"`.
   - Add `compression()` middleware to shrink `/v1/trains`, `/v1/departures/:station`, `/v1/trip`, and `/v1/alerts` payloads by ~75–85%.
   - Set `maxAge: 86400` on `cors()` so browsers cache `OPTIONS` preflights across `POST /v1/trip` and `POST /v1/sync` (saving 1 RTT per search on slow links; optionally supporting `GET /v1/trip` skips preflight even on the first search).
   - Emit `ETag: W/"<snapshot.version>"` + `Cache-Control: no-cache` on snapshot-backed GET routes and remove `cache: "no-store"` in `requestJson` so unchanged 10s/15s polls return empty `304 Not Modified` responses.

---

### Tier 2 — Fewer round-trips & faster perceived load

5. **Add `<link rel="preconnect">` in `layout.tsx`**
   - Preconnecting to `NEXT_PUBLIC_API_URL` (Northflank) and `NEXT_PUBLIC_MAP_TILES_URL` (Cloudflare R2) in [`apps/web/src/app/layout.tsx`](../apps/web/src/app/layout.tsx) overlaps DNS + TCP + TLS with bundle download, saving ~0.8–1.5s on 3G before the first API request starts.

6. **Prioritize primary route data over background alerts**
   - `LiveDataProvider` fires `GET /v1/alerts` immediately on mount across all routes, competing on slow connections with `/v1/departures/:station`, `/v1/trains`, or `/v1/trip`.
   - Deferring the initial `/v1/alerts` request slightly (~500 ms or after primary route data settles on non-`/alerts` routes) and giving primary fetches `priority: "high"` puts departures and trains on screen faster.

7. **Pre-render all 50 `/stations/[id]` pages at build time**
   - [`apps/web/src/app/stations/[id]/page.tsx`](../apps/web/src/app/stations/%5Bid%5D/page.tsx) currently renders dynamically on request. Adding `generateStaticParams()` using the static station list serves all 50 station pages directly from the CDN with minimal TTFB.

8. **Adaptive polling, local countdown ticking, and slimmer train coordinates**
   - Respect `navigator.connection?.saveData` and `effectiveType` (`slow-2g`, `2g`, `3g`) to widen polling intervals (e.g., `/v1/trains` 10s → 20–30s, `/v1/departures` 15s → 30s) while decrementing departure countdowns locally between polls.
   - Round `lat`/`lng` in `/v1/trains` to 5 decimal places (~1.1 m precision) to reduce JSON bytes per poll.

---

### Tier 3 — Map (`/map`) load optimizations

`/map` adds MapLibre GL (~241 KB brotli), `maplibre-gl-worker.mjs` (543.6 KB raw), two TTF fonts (191.6 KB raw), and PMTiles range requests against the ~191 MB extract (`public/map/bay-area.pmtiles` locally / Cloudflare R2 in production).

9. **Long-lived immutable caching for `public/map/*`**
   - Add `headers()` in [`apps/web/next.config.mjs`](../apps/web/next.config.mjs) setting `Cache-Control: public, max-age=31536000, immutable` on versioned/hashed `/map/maplibre-gl-worker.mjs` and `/map/fonts/*.ttf` assets so repeat visits skip revalidation.

10. **Subset MapLibre TTF fonts**
    - `Manrope-Medium.ttf` and `Manrope-SemiBold.ttf` in `apps/web/public/map/fonts/` are 95.8 KB each with full glyph sets. Subsetting to Basic Latin (`U+0020–007E` plus common punctuation) shrinks them to ~15–20 KB each (~80% reduction).

11. **Schematic-first rendering, data-saver basemap toggle, and R2 CORS `MaxAgeSeconds`**
    - Because `MAP_LINES` and `MAP_STATIONS` are already bundled locally in [`apps/web/src/generated/map-geo.ts`](../apps/web/src/generated/map-geo.ts), BART lines/stations/trains can render cleanly without blocking on street tiles; on `saveData` or ultra-slow connections, skip fetching PMTiles street tiles until the user zooms in or taps to load streets.
    - Ensure the Cloudflare R2 CORS policy configures `MaxAgeSeconds: 86400` and exposes `ETag` / `Content-Range` so PMTiles HTTP Range requests do not trigger repeated `OPTIONS` preflights.

---

### Tier 4 — Instant repeat visits (aligned with `docs/OFFLINE.md`)

12. **Service Worker app-shell precaching & stale-while-revalidate startup (`T-21` / `T-22`)**
    - Once `@tidebound/bart-data` client bloat is removed, precaching the app shell, hashed JS/CSS, and map worker/fonts in a Service Worker drops repeat-visit shell load to <200 ms.
    - Hydrating from cached last-known delays/estimates (`"Estimated"` pill per [`OFFLINE.md`](OFFLINE.md)) removes blank spinners when reopening the app on 2G or in a tunnel, upgrading seamlessly when live responses arrive.

---

## 3. Rough Slow 3G estimates (~400 kbps, 400 ms RTT)

| Scenario                           |                 Current baseline (est.) | After Tier 1 + Tier 2 |          After Tier 4 (repeat visit) |
| ---------------------------------- | --------------------------------------: | --------------------: | -----------------------------------: |
| Cold load `/departures` or `/plan` |      ~11–16s to interactive + live data |         **~3.5–5.5s** | **<0.5s** shell + immediate estimate |
| Cold load `/map` (lines + trains)  |                                 ~18–25s |            **~7–10s** |                              **<1s** |
| Trip search (`POST /v1/trip`)      | ~1.2–2s (preflight + uncompressed JSON) |         **~0.5–0.8s** |  **<0.1s** (local estimate fallback) |

**Recommended first wave:** `#1` (`bart-data` subpath exports) + `#2` (lazy `socket.io-client` & split `mock-data`) + `#3` (polling abort-loop fix) + `#4` (backend compression/CORS/ETag) + `#5` (`preconnect`). None of these conflict with planned offline work (`T-17`–`T-24`).
