# @baybound/web

Next.js App Router web portal for Baybound, built to [`docs/DESIGN.md`](../../docs/DESIGN.md) on top of [`@baybound/bart-ui`](../../packages/bart-ui/README.md), [`@baybound/bart-data`](../../packages/bart-data/README.md), and [`@baybound/bart-math`](../../packages/bart-math/README.md).

## Current scope (UI design layer)

This initial build delivers the full design system, pages, motion choreography, light/dark themes, Open Graph link previews, and interactive client preferences backed by static `@baybound/bart-data` plus typed fixtures (`src/lib/mock-data.ts`). The map (`/map`) is a live MapLibre map over our self-hosted street tiles (below). Live backend REST/WebSocket wiring and the `upcomingStops` backend field are still to come.

## Commands

```bash
pnpm --filter @baybound/web dev               # run Next.js dev server on http://localhost:3000
pnpm --filter @baybound/web dev:host          # run Next.js dev server bound to 0.0.0.0:3000 (LAN-accessible)
pnpm --filter @baybound/web generate:network  # regenerate the network SVG paths and map geometry from bart-data
pnpm --filter @baybound/web build             # generate network SVG + run next build
pnpm --filter @baybound/web start             # serve production Next.js build
pnpm --filter @baybound/web lint              # eslint .
pnpm --filter @baybound/web typecheck         # tsc --noEmit
pnpm --filter @baybound/web test              # run Vitest unit tests
```

## Architecture & production transfer path

- **Static BART lookups:** Station metadata, rail line colors, fares (`@baybound/bart-math`), and `/stations` line order/timetables come straight from `@baybound/bart-data`. Heavy timetable derivation stays server-side in `src/lib/bart-timetable.ts`.
- **Network SVG generator:** `scripts/generate-network.mjs` runs Douglas–Peucker simplification over `@baybound/bart-data` track shapes and writes compact SVG paths + matching lat/lng projection bounds to `src/generated/network-data.ts`.
- **Typed fixture adapter (`src/lib/mock-data.ts` & `src/lib/types.ts`):** All UI components read shapes matching `apps/backend` REST and `socket.io` contracts (`EnrichedDeparture`, `SyncSession`, `TrackedTrain`, `ServiceAlert`, `SnapshotMeta`), so live Phase 2 integration swaps only the data hooks without changing UI components.
- **Map (`src/components/transit/MapCanvas.tsx`, `src/lib/map-style.ts`):** MapLibre 6 + `pmtiles` behind `MapCanvasProps`. `buildMapStyle()` is a pure, tested function that filters the `@protomaps/basemaps` layers to land, water, roads, and labels, recolors them from `bart-ui` tokens, and adds BART lines, stations, and trains from `src/generated/map-geo.ts` (written by `generate-network.mjs`). Labels use the Manrope TTFs in `public/map/fonts` through the style's `font-faces`. `scripts/copy-map-worker.mjs` copies MapLibre's worker into `public/map` on dev and build (gitignored), because bundling breaks the URL MapLibre would load it from.

## Map tiles

The street map reads `public/map/bay-area.pmtiles` (195 MB, gitignored). Without it, the map still draws BART on a blank ground. To make it, get the `pmtiles` CLI from [protomaps/go-pmtiles releases](https://github.com/protomaps/go-pmtiles/releases), pick a recent daily build from `https://build.protomaps.com/` (named `YYYYMMDD.pmtiles`), and run from `apps/web`:

```bash
pmtiles extract https://build.protomaps.com/20261202.pmtiles public/map/bay-area.pmtiles --bbox=-123.03,37.10,-121.25,38.32 --maxzoom=15
```

Add `--dry-run` first to see the size. If you change the box, update `MAP_TILE_BOUNDS` in `src/lib/map-style.ts` to match. Refresh a few times a year, since streets change slowly, and re-upload the file to R2 (below) each time.

## Deploy (Vercel + Cloudflare R2)

The site runs on Vercel. The tile file is too big for git, so it lives on Cloudflare R2, which serves the byte ranges MapLibre asks for and doesn't charge for bandwidth. Until the app reads live data, every page shows a "Sample data only" bar (`SAMPLE_DATA_ONLY` in `src/lib/mock-data.ts`).

**Map tiles on R2:**

1. Create an R2 bucket and upload `public/map/bay-area.pmtiles` (the dashboard takes files up to 300 MB).
2. In the bucket's settings, turn on the public development URL (`https://pub-<id>.r2.dev`). It's rate-limited, so move to a custom domain once the site has one.
3. Add this CORS policy, with the site's real address:

   ```json
   [
     {
       "AllowedOrigins": ["https://<project>.vercel.app"],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["range", "if-match"],
       "ExposeHeaders": ["etag"],
       "MaxAgeSeconds": 3000
     }
   ]
   ```

**Web app on Vercel:**

1. Import the GitHub repo (`apps/web` must be committed and pushed first). Name the project `baybound`, not `bart-...`: the address must not suggest BART runs the site. Set the Root Directory to `apps/web`; the preset becomes Next.js. Leave the build, output, and install commands on their defaults (the build runs `pnpm run build` in `apps/web`, which also writes the network data and copies the map worker), and keep "Include files outside the root directory" on, since the build reads `packages/bart-data`. Node 24 comes from `engines` in `package.json`.
   Don't use "Import .env": the repo's `.env` holds the backend's `BART_API_KEY`, which must never reach Vercel.
2. Add the environment variable `NEXT_PUBLIC_MAP_TILES_URL` = `https://pub-<id>.r2.dev/bay-area.pmtiles`. Once there's a custom domain, also set `NEXT_PUBLIC_SITE_URL` to it; until then, link previews use the Vercel production address.
3. Deploy. Every push to `main` redeploys. The web app needs no secrets. Until the tiles are on R2, the map draws BART lines on a blank ground.

## Train Sync demo fixture codes

Visit `/sync` or navigate directly to `/sync/[code]` to inspect every state in `docs/DESIGN.md` §10.8 & §11.2:

| Code     | State           | Diagram / scenario                                        |
| -------- | --------------- | --------------------------------------------------------- |
| `K7P4M2` | `SYNC_OK`       | Two riders meeting at Bay Fair (`nexus-board`)            |
| `S6M2T4` | `SYNC_OK`       | Rider B boards Rider A's train (`same-train`)             |
| `N3X8M1` | `SYNC_OK`       | Meeting at Bay Fair with wait labels (`nexus-meet`)       |
| `A4D9R3` | `ADJUSTED`      | Delay shift showing changed-value underline               |
| `B2K7X5` | `BROKEN`        | Missed connection at Bay Fair with replacement plan       |
| `W8T2N9` | `WAITING`       | Single rider waiting for friend with prominent share card |
| `EXPIRE` | Expired/unknown | Expired share code fallback screen                        |
