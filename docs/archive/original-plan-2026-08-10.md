# Baybound — BART Utility & Train Sync App: Implementation Plan

> **Archived.** This is the plan as approved on 2026-08-10, kept verbatim for history.
> Many parts are superseded (Redis, Postgres, Docker, accounts, Node 22). The current plan is
> [`docs/PLAN.md`](../PLAN.md); its decision log records what changed and why.

## Context

The repo (`BART-Baybound`) is a blank slate: one commit containing a GPL-3.0 LICENSE. The user supplied an architecture doc (v2.0) for a BART transit utility with a flagship "Multiplayer Train Syncing" feature, split across a Next.js web portal, a React Native (Expo) mobile app, and a Node backend, sharing logic through a Turborepo monorepo. This plan turns that doc into an executable build plan.

**Decisions confirmed with the user:**
1. **Backend: Node.js + TypeScript** — so the shared `bart-math` package is written once and imported by backend, web, and mobile.
2. **Sync pairing: anonymous share-code sessions** — no accounts required for MVP; accounts layer on later.
3. **First milestone: Phase 0 + Phase 1** — monorepo scaffold, shared core packages with tests, and the backend polling engine. Web (Phase 2) and mobile (Phase 3) follow in later sessions.

**Required product detail:** a first-launch disclaimer (exact copy below) must gate both clients.

---

## Data sources & real-world constraints (read before building)

These shape the architecture and differ slightly from the doc's assumptions:

- **BART Legacy API** (`https://api.bart.gov/api/`): `etd.aspx` (real-time departures per station), `stn.aspx` (stations), `route.aspx`, `sched.aspx?cmd=fare` (O-D fares incl. Clipper). Free API key via BART's registration page; the public demo key (`MW9S-E7SL-26DU-VV8V`) works for development but register a project key before launch. JSON output via `&json=y`.
- **GTFS static**: `https://www.bart.gov/dev/schedules/google_transit.zip` — timetables, stops, shapes, and fare tables (`fare_attributes.txt`/`fare_rules.txt` or the newer fares files). This is the source of truth for the trip planner and fare calculator.
- **GTFS-RT**: `https://api.bart.gov/gtfsrt/tripupdate.aspx` (protobuf, decode with `gtfs-realtime-bindings`) and `.../alerts.aspx`. **BART publishes no VehiclePositions feed** — "live train locations" must be *derived* by interpolating TripUpdates against GTFS shapes/timetables. This becomes a function in `bart-math`, not a passthrough. (Verify feed inventory at build time; 511.org's SIRI VehicleMonitoring is a fallback but its free tier is rate-limited too low for 10s polling.)
- **Polling etiquette**: the server polls BART once every 10s (matching the disclaimer's promise) and fans out to all clients from Redis. Clients never hit BART APIs directly. Poller needs jittered backoff on failures and must serve the last-good snapshot with a staleness timestamp.

---

## Monorepo architecture

Turborepo + pnpm workspaces, TypeScript strict everywhere, Node 22+ LTS.

```
/ (BART-Baybound)
├── turbo.json / pnpm-workspace.yaml / package.json
├── docker-compose.yml            # Postgres 16 + Redis 7 for local dev
├── .github/workflows/ci.yml      # pnpm install → turbo lint typecheck test build
├── apps/
│   ├── backend/                  # Milestone 1 (Express + socket.io)
│   ├── web/                      # Phase 2 (Next.js) — scaffolded later
│   └── mobile/                   # Phase 3 (Expo) — scaffolded later
├── packages/
│   ├── bart-config/              # shared tsconfig, ESLint flat config, Prettier
│   ├── bart-data/                # generated static data: stations, lines, timetable, fare table, station coords + geofence radii; refresh script
│   ├── bart-math/                # pure logic: fares, trip planner, position derivation, sync algorithm
│   └── bart-ui/                  # Phase 2+: shared tokens/copy (incl. the canonical disclaimer string constant)
└── scripts/                      # GTFS download/ingest → bart-data/generated/*.json
```

Package names scoped `@baybound/*` (e.g. `@baybound/bart-math`). Vitest for unit tests across packages.

Key principle from the doc, preserved: **all transit math lives in `bart-math` as pure, deterministic functions** `(staticData, realtimeSnapshot, params) → result`, so backend/web/mobile share one implementation and tests run on fixtures with no network.

---

## Milestone 1 — Phase 0: Scaffold

1. Init pnpm workspace + Turborepo; pipelines for `build`, `dev`, `lint`, `typecheck`, `test`.
2. `@baybound/bart-config`: base `tsconfig.json` (strict), ESLint flat config, Prettier.
3. Empty-but-wired `bart-data`, `bart-math`, `apps/backend` packages that build and pass a trivial test.
4. `docker-compose.yml` (Postgres + Redis), `.env.example` (`BART_API_KEY`, `DATABASE_URL`, `REDIS_URL`).
5. GitHub Actions CI running the full turbo pipeline.
6. README: project overview, setup steps, and the disclaimer copy (see below).

## Milestone 1 — Phase 1a: `bart-data` (static data pipeline)

`scripts/refresh-data.ts` downloads the GTFS zip and emits checked-in JSON into `packages/bart-data/generated/`:

- `stations.json` — id/abbr, name, lat/lng, transfer flags, suggested geofence radius (circular; Expo geofencing doesn't do polygons — polygon refinement is an in-app point-in-polygon check in Phase 3/4).
- `lines.json` + `timetable.json` — routes, ordered stop lists, and trip schedules compacted for fast lookup.
- `fares.json` — full O-D fare matrix from GTFS fare files, with rider-category modifiers (Clipper, cash surcharge, youth/senior/RTC discounts).
- `meta.json` — feed version + fetch date, so staleness is visible.

Checked-in generated data keeps `bart-math` tests deterministic and gives mobile its offline dataset later. Re-run the script when BART publishes schedule changes.

## Milestone 1 — Phase 1b: `bart-math` (the shared brain)

All pure functions, heavily unit-tested against `bart-data` fixtures:

1. **Fare calculator** — `calculateFare(orig, dest, riderCategory)` via fare-matrix lookup + modifiers. Spot-check test script compares a sample of pairs against the live `sched.aspx?cmd=fare` endpoint (run manually, not in CI).
2. **Trip planner** — BART's graph is small (~50 stations, transfer nexuses like MacArthur / 19th St / Bay Fair / Balboa Park derived from data, never hardcoded). Timetable-based routing with transfers, `departAt`/`arriveBy` modes; accepts a real-time delay overlay to shift scheduled times.
3. **Train position derivation** — `deriveTrainPositions(timetable, tripUpdates, now)` interpolates each active trip between its last/next stops along GTFS shapes. Powers "live train locations" on both clients.
4. **Sync algorithm (reverse pathfinding, doc §6)** —
   `planSync({riders: [{origin}...], nexusHint?, padding: {minMin: 5, maxMin: 8}}, staticData, rtOverlay) → SyncItinerary`
   - Enumerate candidate nexus stations (shared reachable transfer points) *plus* the same-train case (rider B boards the very train rider A is on, incl. the doc's back-to-back Yellow Line example).
   - For each candidate, reverse-query each rider's origin for departures arriving at the nexus inside the padding window; score by total wait + arrival spread.
   - Emit per-rider instructions: depart time, line/train identity, transfer steps, meet point.
   - `replanSync(itinerary, newRtOverlay)` — recompute + diff, returning `SYNC_OK | ADJUSTED | BROKEN(newItinerary)` so the backend can decide when to push "User A missed the train, new window in 15 min" updates. This same function serves web manual mode and mobile automated mode.

## Milestone 1 — Phase 1c: `apps/backend`

Express + TypeScript, `socket.io` for realtime, Redis (`ioredis`), Postgres via Drizzle (schema scaffolded now; barely used until accounts arrive).

- **Poller** (in-process worker): every 10s fetch GTFS-RT TripUpdates + ETD for enrichment; every 60s fetch alerts. Normalize → write versioned snapshot to Redis (`rt:snapshot`, `rt:etd:{stn}`) with `updatedAt`. Jittered exponential backoff; never serve an error when a last-good snapshot exists — serve it with its age.
- **REST API** (`/v1`):
  - `GET /stations`, `GET /fare?orig&dest&category`, `GET /departures/:station`, `POST /trip` — thin wrappers over `bart-data` + `bart-math` + Redis snapshot.
  - `GET /trains` — derived live positions.
  - Sync sessions (Redis hashes, 6-char share code, ~4h TTL): `POST /sync` (create → code), `POST /sync/:code/join`, `GET /sync/:code`, `POST /sync/:code/plan` (runs `planSync` with manual inputs — this is the web portal's manual mode).
- **Realtime**: socket.io room per sync code. A watcher re-runs `replanSync` for active sessions whenever the snapshot version changes and broadcasts `ADJUSTED`/`BROKEN` diffs. (Mobile push in Phase 3 reuses this watcher, adding Expo Push delivery.)
- Zod validation on all inputs; snapshot staleness included in every realtime-derived response.

---

## Later milestones (planned now, built next)

**Phase 2 — Web portal (`apps/web`, Next.js App Router):** trip planner + fare calculator UI on the shared packages; live departures + derived train map (MapLibre with GTFS shapes); manual sync flow (create/join by code, enter your station, see synced itinerary, socket.io live updates); **first-visit disclaimer modal** (localStorage flag). Playwright smoke tests.

**Phase 3 — Mobile app (`apps/mobile`, Expo):** requires an EAS dev build — background location does not work in Expo Go. Implements the doc §5 passenger state machine as a `TaskManager` background task: circular geofences (State 1) → boarding detection via API-departure + GPS velocity/bearing along track vector (State 2) → automated sync with push (State 3, Expo Push wrapping APNs/FCM) → Doze-mode local scheduled notification ~90s before arrival (State 4, `expo-notifications`) → Tube Mode: pre-cache next-3-station ETAs + itinerary, dead-reckon on cached times + clock + accelerometer when offline (State 5). **First-launch disclaimer screen** (AsyncStorage) before any permission prompts.

**Phase 4 — Optimization & accounts:** tune velocity heuristics and geofence radii with field data; battery profiling; polygon refinement for tricky stations; then user accounts (saved home/work, named friends) on the already-scaffolded Postgres schema.

---

## Disclaimer (product requirement — exact copy)

Stored once as a constant (in `bart-ui` copy module; README too) and shown on first launch of web and mobile before use:

> "This app uses live BART API data to calculate the math for your commute. While we update every 10 seconds, transit is unpredictable. Always trust the physical platform signs, and when in doubt, cross-reference with official BART channels."

---

## Verification (Milestone 1)

1. `pnpm install && pnpm turbo run lint typecheck test build` — green locally and in CI.
2. `bart-math` test suites: fare lookups vs. known published fares; trip-planner fixtures (same-line, cross-line via transfer); sync scenarios (same-train, nexus meet, delay → `ADJUSTED`, missed train → `BROKEN` with replan).
3. `docker compose up -d`, run data refresh script, start backend: curl `/stations`, `/fare`, `/departures/EMBR`, `/trains`; confirm Redis snapshot age stays under ~15s.
4. Two terminal socket.io clients: create session, join by code, POST manual plan, verify both receive the itinerary; simulate a delay overlay and verify an `ADJUSTED` broadcast.
5. Kill network to the poller; confirm API serves last-good snapshot with rising `updatedAt` age instead of erroring.

## Risks / notes

- **No VehiclePositions feed** — positions are estimates; UI copy should say "approximate," which the disclaimer supports.
- **10s polling** is server-side only and within reasonable use of BART's feeds; keep backoff + conditional requests.
- **Expo Go can't test background location** — Phase 3 needs EAS dev builds; APNs needs a paid Apple developer account.
- **GPL-3.0 + iOS App Store** has historical friction; as sole copyright holder the user can dual-license the mobile app if it ever matters — flag before App Store submission.
- **Schedule changes**: re-run the data refresh when BART updates GTFS (check `meta.json` feed version; automate later).
