# @tidebound/backend

Single-process Node 24 API and realtime fan-out server (Express 5 + `socket.io` + Zod + `gtfs-realtime-bindings`), consuming `@tidebound/bart-data` and `@tidebound/bart-math`. There is no database, Redis, or Docker: snapshots live in memory, active 4h-TTL Train Sync sessions and Web Push registrations live in memory (and optionally checkpoint atomically as JSON files under `STATE_DIR`), and raw BART feed payloads are appended as daily NDJSON logs before decoding.

## Commands

```bash
pnpm --filter @tidebound/backend dev       # tsx watch src/index.ts
pnpm --filter @tidebound/backend build     # bundle ESM output into dist/index.js via tsup
pnpm --filter @tidebound/backend start     # run compiled dist/index.js
pnpm --filter @tidebound/backend test      # run offline Vitest suite (mocks + static data)
```

> **Note:** Unit and integration tests run completely offline against synthetic protobuf/JSON fixtures and never hit `api.bart.gov`. Running `dev` or `start` enables live BART polling (`enablePoller: true`), which requires the maintainer's go-ahead per [`AGENTS.md`](../../AGENTS.md).

## Deploying (Northflank)

The backend runs on Northflank as a combined service: it builds from `main` with the Heroku
buildpack (`heroku/builder:26`, build context `/`) and runs one instance, because syncs live in
memory. Settings that matter:

- The buildpack runs the root `heroku-build` script instead of `build`, so it builds only the
  backend. The web app can't build there: the buildpack keeps packages outside `/workspace`,
  and Turbopack won't read them. Vercel builds the web app.
- Root `engines.node` is `24.x`, so the buildpack installs the Node we develop on.
- Start command (custom command, launcher process): `node apps/backend/dist/index.js`. Port
  `4000`, HTTP, public; health check `/health`.
- Runtime variables: `BART_API_KEY` (the maintainer's key), `CORS_ORIGIN` (the web origin),
  `RAW_LOG_DIR=off`, `PORT=4000`, and static `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY`. When a
  persistent volume is mounted at `/data`, `STATE_DIR` defaults to `/data` automatically so
  active 4h-TTL Train Sync sessions and push registrations survive server restarts.
- Path rules allow only `apps/backend/`, `packages/bart-math/`, `packages/bart-data/`,
  `packages/bart-config/`, and the root `package.json`, `pnpm-lock.yaml`,
  `pnpm-workspace.yaml`, and `turbo.json`. Pushes that only touch the web app or docs don't
  restart the server and end active syncs.

## Environment variables

| Variable                | Default                                       | Purpose                                                                                |
| ----------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------- |
| `PORT`                  | `4000`                                        | HTTP + `socket.io` listen port                                                         |
| `BART_API_KEY`          | `MW9S-E7SL-26DU-VV8V`                         | BART Legacy API key (public demo key in `.env.example`; real key in gitignored `.env`) |
| `CORS_ORIGIN`           | `*` (`true`)                                  | Comma-separated allowed CORS origins for REST & `socket.io`                            |
| `RAW_LOG_DIR`           | `logs`                                        | Directory for `<YYYY-MM-DD>-<feed>.ndjson` raw logs, or `off` to disable               |
| `STATE_DIR`             | `/data` on Linux when writable, else off      | Directory for restart-safe `sessions.json` and `push-state.json`, or `off`             |
| `FAST_POLL_MS`          | `10000`                                       | Poll interval (ms) for GTFS-RT TripUpdates and legacy ETD                              |
| `SLOW_POLL_MS`          | `60000`                                       | Poll interval (ms) for GTFS-RT ServiceAlerts and legacy elevator advisories            |
| `SESSION_TTL_MS`        | `14400000`                                    | In-memory Train Sync session TTL (4 hours)                                             |
| `BART_TRIP_UPDATES_URL` | `https://api.bart.gov/gtfsrt/tripupdate.aspx` | Override TripUpdates feed URL                                                          |
| `BART_ALERTS_URL`       | `https://api.bart.gov/gtfsrt/alerts.aspx`     | Override ServiceAlerts feed URL                                                        |
| `BART_LEGACY_API_URL`   | `https://api.bart.gov/api`                    | Override legacy BART API base URL                                                      |
| `WEB_PUSH_ENABLED`      | `true`                                        | Enable in-memory Web Push notifications (`/v1/push/*`)                                 |
| `VAPID_PUBLIC_KEY`      | _(ephemeral generated)_                       | Optional persistent VAPID public key for Web Push                                      |
| `VAPID_PRIVATE_KEY`     | _(ephemeral generated)_                       | Optional persistent VAPID private key for Web Push                                     |
| `VAPID_SUBJECT`         | `https://tidebound.org`                       | VAPID contact URI/mailto for browser push services                                     |

## Polling & failure behavior

- [`BartPoller`](src/poller/bart-poller.ts) writes every raw feed response to [`RawFeedLogger`](src/poller/raw-logger.ts) before parsing.
- Failed polls record `lastErrors[feed]` and back off exponentially with jitter (`computeBackoffMs`, capped at `120_000` ms) without clearing the last good snapshot or bumping `snapshot.version`.
- Every realtime response includes `snapshot: { version, updatedAtMs, ageMs, stale }` (`stale` becomes `true` after `STALE_SNAPSHOT_MS = 30_000` ms).
- BART reports Antioch-extension trains (Pittsburg Center, Antioch) under trip IDs the schedule doesn't have. The TripUpdates parser puts platforms seen only under such IDs in `overlay.unmatchedStopIds`, and bart-math marks trains at or next to them `realtime: false`. Departures there still come live from ETD.
- [`DisruptionWatcher`](src/disruptions/watcher.ts) runs bart-math's `deriveDisruptions` and `deriveHeldTrains` once per TripUpdates update (and every 60 s while that feed is stale). It keeps a 15-minute sliding window of per-trip ETA/delay samples for held-train detection (`heldSec`/`heldSinceMs` when ETA at `nextStationId` slips ≥4 min without advancing), holds a live disruption through one missed update, keeps live marks for 2 minutes of a stale feed (schedule closures stay), and keeps the last good result if the math throws. All in memory; a restart brings schedule closures back on the first run. Rules: [`docs/DISRUPTIONS.md`](../../docs/DISRUPTIONS.md).

## REST API (`/v1` + `/health`)

All query/body inputs are validated with Zod (`400 { error, details }` on invalid input).

| Method & Path                 | Query / Body                                                                                                                                   | Response (`200` unless noted)                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /health`                 | —                                                                                                                                              | `{ status: "ok", service: "tidebound-backend", dataVersion, time }`                                                                                                                                                                                                                                                                                                                               |
| `GET /v1/stations`            | `?transferOnly=true\|false`                                                                                                                    | `{ stations, lines, meta }`                                                                                                                                                                                                                                                                                                                                                                       |
| `GET /v1/fare`                | `?orig=<STN>&dest=<STN>&category=clipper\|youth\|senior\|start`                                                                                | `{ fare, allCategories }` (`400` if station/category unknown)                                                                                                                                                                                                                                                                                                                                     |
| `GET /v1/departures/:station` | —                                                                                                                                              | `{ stationId, stationName, departures, scheduled, alerts, snapshot }` — each entry in `departures` merges raw ETD fields with `resolved` from `resolveDepartures`; `scheduled` holds `deriveScheduledDepartures` rows for lines with `realtime: false` (the OAK connector), otherwise `[]` (`404` if station unknown)                                                                             |
| `POST /v1/trip`               | `{ origin, destination, mode?, serviceDate?, timeSec?, timestamp?, maxTransfers?, maxResults?, searchWindowSec?, fareCategory?, includeBus? }` | `{ itineraries, snapshot }` — each itinerary includes `warnings` from `findAlertsForItinerary`                                                                                                                                                                                                                                                                                                    |
| `GET /v1/trains`              | `?lineId=<slug>&includeBus=true\|false`                                                                                                        | `{ trains, count, disruptions, snapshot }` — `disruptions` is the watcher's `Disruption[]` (closed and late stretches; only that line's with `?lineId`). Live trains whose `nextStationId` ETA slipped ≥4 min in the watcher's 15-min window include `heldSec` and `heldSinceMs`. When live GTFS-RT `TripUpdates` are present, omits unconfirmed scheduled trips on realtime lines (preventing ghost trains during delays/drops) while keeping schedule-only lines (`grey` / OAK) and unmatched Antioch-extension segments |
| `GET /v1/trains/:tripId`      | —                                                                                                                                              | `{ train, snapshot }` (`train` includes `upcomingStops: UpcomingStop[]` and optional `heldSec`/`heldSinceMs` when held; `404` if trip not currently active)                                                                                                                                                                                                                                                                                      |
| `GET /v1/alerts`              | `?lineId=<slug>&stationId=<STN>&source=gtfs-rt\|elevator`                                                                                      | `{ alerts, count, planned, snapshot }`. `planned` is upcoming work from bart.gov's RSS (unfiltered; see below)                                                                                                                                                                                                                                                                                    |
| `GET /v1/overlay`             | —                                                                                                                                              | `{ overlay, snapshot }` — raw per-train GTFS-RT `TripUpdates` overlay for on-device offline estimates (BART data only, nothing about riders)                                                                                                                                                                                                                                                      |
| `POST /v1/sync`               | `{ origin, label?, earliestDepartureSec?, destination?, nexusHint?, padding?: { minMinutes, maxMinutes } }`                                    | `201 { session, riderId, snapshot }` (generates 6-char code)                                                                                                                                                                                                                                                                                                                                      |
| `POST /v1/sync/:code/join`    | `{ origin, label?, earliestDepartureSec? }`                                                                                                    | `{ session, riderId, snapshot }` (`404` if missing/expired)                                                                                                                                                                                                                                                                                                                                       |
| `GET /v1/sync/:code`          | —                                                                                                                                              | `{ session, snapshot }` (`404` if missing/expired)                                                                                                                                                                                                                                                                                                                                                |
| `POST /v1/sync/:code/plan`    | Optional `{ destination?, nexusHint?, padding?, serviceDate?, timeSec?, maxTransfersPerRider?, searchWindowSec?, fareCategory?, includeBus? }` | `{ session, itinerary, snapshot }` (`400` if `< 2` riders; broadcasts `PLANNED` on `socket.io`)                                                                                                                                                                                                                                                                                                   |
| `GET /v1/push/config`         | —                                                                                                                                              | `{ enabled, publicKey }` (`Cache-Control: no-store`)                                                                                                                                                                                                                                                                                                                                              |
| `POST /v1/push/alarms`        | `{ subscription, tripId, stationId, leadMinutes, lineId?, headsign?, serviceDate?, arrivalSec? }`                                              | `201 { id, expiresAtMs }` — registers ephemeral in-memory background stop alarm (max 4h TTL)                                                                                                                                                                                                                                                                                                      |
| `DELETE /v1/push/alarms/:id`  | —                                                                                                                                              | `{ removed }` — removes registered push alarm by ID (`DELETE /v1/push/alarms` also removes by `{ endpoint, tripId }`)                                                                                                                                                                                                                                                                             |
| `POST /v1/push/sync/:code`    | `{ subscription, riderId? }`                                                                                                                   | `201 { code, expiresAtMs }` (`404` if missing/expired) — subscribes device to background Train Sync `PLANNED`/`ADJUSTED`/`BROKEN` alerts; `DELETE /v1/push/sync/:code` with `{ endpoint }` unsubscribes                                                                                                                                                                                           |
| `POST /v1/push/test`          | `{ subscription }`                                                                                                                             | `{ sent: true }` (rate-limited 5 / 5 min per endpoint) — sends a sample Web Push notification to verify delivery                                                                                                                                                                                                                                                                                  |

## `socket.io` wire protocol

Implemented in [`src/realtime/socket.ts`](src/realtime/socket.ts). Rooms are keyed as `sync:<CODE>` (uppercase 6-char share code) and `train:<tripId>`.

### Client → Server events

| Event               | Payload              | Ack payload                                                 |
| ------------------- | -------------------- | ----------------------------------------------------------- |
| `sync:subscribe`    | `{ code: string }`   | `{ ok: true, session, snapshot }` or `{ ok: false, error }` |
| `sync:unsubscribe`  | `{ code: string }`   | —                                                           |
| `train:subscribe`   | `{ tripId: string }` | `{ ok: true, train, snapshot }` or `{ ok: false, error }`   |
| `train:unsubscribe` | `{ tripId: string }` | —                                                           |

### Server → Client events

| Event            | Trigger                                                                             | Payload                                                                                                                                                                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sync:state`     | Immediate on `sync:subscribe`                                                       | `{ session, snapshot }`                                                                                                                                                                                                                                                 |
| `sync:update`    | On `POST /v1/sync/:code/plan` (`"PLANNED"`) or snapshot version bump (`replanSync`) | `"PLANNED"`: `{ event, code, session, itinerary, snapshot }` · `"ADJUSTED"`: `{ event, code, session, itinerary, planChanged, maxTimeShiftSec, scoreImprovementSec, snapshot }` · `"BROKEN"`: `{ event, code, session, itinerary, brokenItinerary, reasons, snapshot }` |
| `sync:error`     | Invalid or expired `sync:subscribe`                                                 | `{ code, error }`                                                                                                                                                                                                                                                       |
| `train:position` | Immediate on `train:subscribe` and on snapshot version bump                         | `{ tripId, train, snapshot }` (`train` includes `upcomingStops: UpcomingStop[]` and optional `heldSec`/`heldSinceMs` when held, or `null` if inactive)                                                                                 |

## Live feed behavior & parser notes

- [`parseLegacyEtdJson`](src/poller/parsers.ts) normalizes BART's legacy `"BEIGE"` OAK connector color to `"grey"` to match GTFS route IDs.
- [`parsePlannedAdvisoriesRss`](src/poller/parsers.ts) reads bart.gov's planned service, elevator, and escalator RSS feeds, polled every 15 minutes (`PLANNED_POLL_MS`) outside the slow cycle's backoff. BART's items repeat, linger for months, and have cut-off, double-escaped descriptions with no structured dates, so it keeps only the title, the `https://www.bart.gov/` link, and the posting date, drops repeats, and drops items posted over 45 days ago.
- [`parseLegacyElevatorsJson`](src/poller/parsers.ts) drops benign status banners (such as `"Attention passengers: All elevators are in service."`) when no station code or name is matched.
- [`src/poller/parsers.ts`](src/poller/parsers.ts) loads `gtfs-realtime-bindings` via `createRequire` so the `tsup` ESM bundle runs cleanly under Node 24.
