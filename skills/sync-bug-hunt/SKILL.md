# Train Sync bug hunt

A three-step loop run by Neon and Claude together. Use it only when the maintainer asks for
a sync bug hunt or names this folder. After reading this file, read your own role file in
this folder: `NEON.md` for Neon (Antigravity), `CLAUDE.md` for Claude (Claude Code).

## The loop

1. **Neon writes `plan.md`:** the scenarios to run. Each one lists the riders, the steps, and
   what to watch for.
2. **Claude writes `findings.md`:** runs every scenario in a browser with several riders and
   reports what happened.
3. **Neon writes `spec.md`:** checks each finding against the server logs and the code, then
   writes the final bug spec.

The loop ends at `spec.md`. The maintainer decides what gets fixed, when, and by whom.
Nobody edits app code during the loop.

The maintainer passes the turn ("plan is ready", "findings are ready"). Don't start your step
until you're told the previous one is ready.

## Handoff files

Each agent writes only in its own worktree, in a `.sync-bug-hunt/` folder at the worktree root.
The folder is gitignored and never committed. **A new run overwrites the last run's files.**
Old bug reports must not stay around where a later agent could take them for current truth.

| File          | Written by | Lives in          |
| ------------- | ---------- | ----------------- |
| `plan.md`     | Neon       | Neon's worktree   |
| `findings.md` | Claude     | Claude's worktree |
| `spec.md`     | Neon       | Neon's worktree   |

Read the other agent's file directly from its worktree, the sibling folder ending in
`-neon` or `-claude` (for example `../BART-Baybound-neon/.sync-bug-hunt/plan.md`). Reading
another worktree is fine. Never edit it or run git in it.

Start every file with one line giving the run date, the commit Neon's dev servers are
running (`git rev-parse --short HEAD` in Neon's worktree), and the plan's title.

## Test environment

- **Servers:** Neon's dev servers, web `http://localhost:3100` and API `http://localhost:4100`,
  started from Neon's worktree. Check they're up before starting. Don't restart or stop them.
- **Room logs:** `<Neon's worktree>/apps/backend/logs/sync/<date>-<CODE>.ndjson`, one JSON line
  per revision (time, revision, status, summary, each rider's progress and legs). The date is
  **UTC**, so a Pacific evening run lands in the next day's file.
- **Rider limit:** `MAX_RIDERS_PER_SYNC_SESSION` in `apps/backend/src/routes/v1-context.ts`.
  Check it before planning a big room.
- **Times:** legs give `departureSec` / `arrivalSec` as seconds since midnight of the service
  day (Pacific). Late evenings have 20-minute headways, so a missed train costs 20 minutes.

## API cheat sheet

Check these against `apps/backend/src/routes/` before relying on them. Details drift.

- `GET /v1/sync/:code` returns the session: `revision`, `status`, `lastChangeSummary`,
  `hostRiderId`, `riders[]` (`progress`, `activeLegIndex`, `origin`, `boardedTripId`,
  `departedLegTripId`, `liveTrainStatus`), and `itinerary` (`kind`, `meetStationId`,
  `sharedTripId`, `riders[].legs[]` with trip, stations, platforms, and times).
- `POST /v1/sync/:code/riders/:riderId/progress` with body `{ "action": … }` and header
  `x-rider-token`. Valid actions are in `progressBodySchema`
  (`apps/backend/src/routes/v1-schemas.ts`).
- `POST /v1/sync/:code/plan` with body `{}` replans with any rider's token. Changing room
  settings needs the host's token.
- `GET /v1/departures/:station` and `GET /v1/trains/:tripId` show where trains are.
- Each browser origin keeps its rider credentials in localStorage: `tidebound.syncTokens`
  (code → token) and `tidebound.syncRiders` (code → rider id).

## App behavior that shapes every test

- **Boarded window:** "Boarded" only appears once a rider is in `BOARDING_PROMPT`,
  `BOARDING_LEAD_SEC` (10 min) before the planned departure. Plan steps around the live
  timetable.
- **Hidden summaries:** the change-summary line under the status card only shows while the
  room is `ADJUSTED` or `BROKEN` (`SyncRoomView.tsx`). A manual `POST /plan` returns `SYNC_OK`,
  so a stale summary stays hidden until the next live replan.
- **Live replans:** an `ADJUSTED` replan fires every few minutes from live timing shifts. The
  status drops back to `SYNC_OK` on the next tick, about 10 s later.
- **Revision churn:** revisions go up every 10–30 s even when nothing visible changes (live
  train status updates).

## Ground rules

- No app code edits during the loop. The only output is the three handoff files.
- Test only against Neon's dev servers. Don't call BART's feeds directly, run
  `pnpm refresh-data`, or start another backend (AGENTS.md rule 1). Reading Neon's running
  backend and its logs is fine.
- Never put rider tokens in the handoff files or in chat.
- Give times as Pacific clock time plus the room revision, e.g. `22:31:08 rev 4`.
- The loop ends at `spec.md`.
