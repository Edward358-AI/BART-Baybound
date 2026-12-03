# Tasks

Who is doing what right now. [`docs/PLAN.md`](docs/PLAN.md) says what Baybound needs and why;
this file splits it into tasks and assigns them. [`AGENTS.md`](AGENTS.md) covers how to work
in the repo, including the worktree each agent works in.

## How to use this file

- **Read it at the start of every session**, right after AGENTS.md. Carry on with your
  `In progress` task if you have one; otherwise take the first `Open` task assigned to you.
- **Edit it in your own worktree,** like any other file, and land it the way AGENTS.md
  describes. Before reading it, run `git fetch origin` and `git rebase origin/main` (or read
  `git show origin/main:TASKS.md`), so you see the other agent's latest claims.
- **Claim before you start:** set the status to `In progress`, commit only this file
  (`Tasks: claim T-06`), and land it right away so the other agent sees it. Claim when your
  branch has nothing else waiting to land, so the claim doesn't carry half-done work with it.
  Notes, blocks, and finishes can ride along with your next landing.
- **Only touch your own tasks.** To take an unassigned task, put your name in Owner as you
  claim it. Don't take another agent's task; add a note to it, or ask the maintainer. If both
  agents' edits to this file collide during a rebase, keep both.
- **Owners:**
  - `Neon`: Antigravity.
  - `Claude`: Claude Code, Opus.
  - `Maintainer`: decisions, accounts, secrets, and anything that costs money or publishes.
- **Statuses:** `Open`, `In progress`, `Blocked` (say on what), and `Done`.
- **When you finish:** move the task to Done with the short hash of the commit that landed it
  on `main` and the date. Update PLAN.md as AGENTS.md rule 7 says; that goes in the code
  commit, not here.
- **Found new work?** Add it under Open with the next free ID. Leave Owner as `—` if it isn't
  obvious who should do it, and the maintainer will assign it. One task is one change that
  can land on its own, so split anything bigger.
- **Keep it short:** a line or two per task. Details belong in PLAN.md, DESIGN.md, or the code.
  Keep the last 10 done tasks; git history has the rest.

## In progress

| ID   | Task                                                                                                                                               | Owner  | Notes                                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------- |
| T-06 | Check the crowded map on live data at a weekday peak (lanes, the train picker, and the 10s tweening together) and retune the numbers if needed.    | Neon   | Started 2026-12-03. Testing live 8am weekday peak on baybound.vercel.app. |
| T-25 | Planned advisories: poll BART's planned service, elevator, and escalator RSS feeds on the server and list them on the alerts page.                 | Claude | Started 2026-12-03. Maintainer OK'd the new feeds.                        |
| T-26 | Name the bundled schedule by BART's file name (`google_transit_20260810-20270108_v04.zip`) instead of `feed_version` 72, which BART never changes. | Claude | Started 2026-12-03.                                                       |

## Blocked

| ID  | Task | Owner | Notes |
| --- | ---- | ----- | ----- |

## Open

| ID   | Task                                                                                                                                            | Owner      | Notes                                                                                                                                                                                                  |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| T-08 | Refresh the GTFS data as soon as BART publishes a feed newer than v72; the bundled timetable expires on 2027-01-10.                             | Neon       | `pnpm refresh-data` contacts BART, so ask the maintainer first (AGENTS.md rule 1). BART keeps `feed_version` at 72 across revisions, so watch the file name the permalink redirects to instead (T-26). |
| T-17 | Offline mode: `deriveScheduledDepartures` in `bart-math`, giving a station's upcoming trains from the timetable shifted by an overlay's delays. | —          | [`docs/OFFLINE.md`](docs/OFFLINE.md) §4.2.                                                                                                                                                             |
| T-18 | Offline mode: `GET /v1/overlay` on the backend, sending the raw per-train delays with snapshot meta.                                            | —          | OFFLINE.md §4.3. A backend push restarts Northflank and ends live syncs, so land it outside rush hour.                                                                                                 |
| T-19 | Offline mode: a service worker and web app manifest, so the app's pages and code open with no signal.                                           | —          | OFFLINE.md §4.4. Includes the Privacy page line.                                                                                                                                                       |
| T-20 | Offline mode: departures, map trains, and train details computed on the device when the server can't be reached, plus the "Estimated" pill.     | —          | OFFLINE.md §3 and §4.5. Needs T-17, T-18, and T-19.                                                                                                                                                    |
| T-21 | Offline mode: trip planning on the device, stop alarms that keep counting with the socket down, and Train Sync's offline note.                  | —          | OFFLINE.md §3 and §4.5. Needs T-20.                                                                                                                                                                    |
| T-22 | Offline mode: cut the offline street map file (zoom 14 and below, around BART) from `bay-area.pmtiles` and upload it to R2.                     | Maintainer | OFFLINE.md §4.6. An agent can cut it if you OK downloading the `pmtiles` tool; the R2 upload and Vercel env var are yours.                                                                             |
| T-23 | Offline mode: "Save offline map" on the map page, and the map falls back to the saved file tile by tile.                                        | —          | OFFLINE.md §4.6. Needs T-19 and T-22.                                                                                                                                                                  |
| T-24 | Offline mode: ride through the Transbay Tube with departures, the map, and a stop alarm open, and file what breaks.                             | Maintainer | OFFLINE.md §5. After T-20, T-21, and T-23.                                                                                                                                                             |

## Backlog

Deferred by the maintainer and not assigned yet:

- A custom domain.
- A longer promo video (15 seconds or more).
- Phase 3, the mobile app (spring 2027, PLAN.md §9).

## Done

| ID   | Task                                                                                                                                                | Owner  | Landed                |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------- |
| T-16 | Offline mode spec: how the app behaves with no signal ([`docs/OFFLINE.md`](docs/OFFLINE.md)), split into T-17 to T-24.                              | Claude | `90695a1`, 2026-12-03 |
| T-07 | Shared-track line offsets on the map: draw routes that share track side by side instead of stacked, with the shared segments derived from the data. | Neon   | `1c1e294`, 2026-12-03 |
| T-09 | Fix duplicate `"Share this code"` cards on mobile (`<1024px`) in `SyncRoomView` while `status === "WAITING"`.                                       | Neon   | `88f35fc`, 2026-12-03 |
| T-10 | Format `MergeDiagram` instructions (`sync-ok`) with full station names and 12-hour times instead of raw codes and `09:19` (`DESIGN.md §14`).        | Neon   | `88f35fc`, 2026-12-03 |
| T-11 | Sort `DeparturesView` sidebar `SavedStationSummary` by earliest `departureSec`/`minutes` instead of raw ETD group order (`departures[0]`).          | Neon   | `88f35fc`, 2026-12-03 |
| T-12 | Fall back to `alert.description` in `AdvisoryBar` and `ItineraryCard` when BART sends a generic `"BART.gov Alert"` `header`.                        | Neon   | `88f35fc`, 2026-12-03 |
| T-13 | Normalize all-caps `"ELEVATOR Advisory"` headings from `parseLegacyElevatorsJson` to sentence case (`"Elevator advisory"`, `DESIGN.md §14`).        | Neon   | `88f35fc`, 2026-12-03 |
| T-14 | Format `PlanView` mobile collapsible summary time in 12-hour format (`depart 8:30 am`) instead of raw `<input type="time">` `"08:30"`.              | Neon   | `88f35fc`, 2026-12-03 |
| T-15 | Avoid leaving tall mobile `HomeView` `<ScrollReveal>` sections invisible (`opacity: 0`) before scrolling (`threshold: 0.15` on `390px`).            | Neon   | `88f35fc`, 2026-12-03 |
| T-04 | Visual review of the wired web app at `390px` and `1440px` (dark & light) against live `:4100`/`:3100`; filed `T-09`..`T-15`.                       | Neon   | `2026-12-03`          |
