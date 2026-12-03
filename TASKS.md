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

| ID  | Task | Owner | Notes |
| --- | ---- | ----- | ----- |

## Blocked

| ID   | Task                                                                                                                                                                                                       | Owner | Notes            |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------- |
| T-03 | Deploy `apps/backend` to the chosen host. The maintainer puts `BART_API_KEY` in the host's secrets and `NEXT_PUBLIC_API_URL` in Vercel. Then confirm `/v1/health` and that the preview leaves sample mode. | Neon  | Blocked on T-02. |

## Open

| ID   | Task                                                                                                                                                | Owner      | Notes                                                                              |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------- |
| T-02 | Choose the backend's host: Railway (only if the ban appeal succeeds), Northflank's free Sandbox, or Fly.io (about $2.19 a month).                   | Maintainer | Needs one always-on Node process with WebSockets (PLAN.md §1).                     |
| T-06 | Check the crowded map on live data at a weekday peak (lanes, the train picker, and the 10s tweening together) and retune the numbers if needed.     | Claude     | Runs the live poller, so ask the maintainer first (AGENTS.md rule 1).              |
| T-07 | Shared-track line offsets on the map: draw routes that share track side by side instead of stacked, with the shared segments derived from the data. | Claude     | DESIGN.md §11.5.                                                                   |
| T-08 | Refresh the GTFS data as soon as BART publishes a feed newer than v72; the bundled timetable expires on 2027-01-10.                                 | Neon       | `pnpm refresh-data` contacts BART, so ask the maintainer first (AGENTS.md rule 1). |
| T-09 | Fix duplicate `"Share this code"` cards on mobile (`<1024px`) in `SyncRoomView` while `status === "WAITING"`.                                       | —          | Hide the right-column `ShareCard` below `1024px` when `WAITING`.                   |
| T-10 | Format `MergeDiagram` instructions (`sync-ok`) with full station names and 12-hour times instead of raw codes and `09:19` (`DESIGN.md §14`).        | —          | Found on `/sync/[code]`.                                                           |
| T-11 | Sort `DeparturesView` sidebar `SavedStationSummary` by earliest `departureSec`/`minutes` instead of raw ETD group order (`departures[0]`).          | —          | Prevents sidebar showing `13 min` next to a `3 min` board.                         |
| T-12 | Fall back to `alert.description` in `AdvisoryBar` and `ItineraryCard` when BART sends a generic `"BART.gov Alert"` `header`.                        | —          | Surfaces actionable notice instead of bare boilerplate.                            |
| T-13 | Normalize all-caps `"ELEVATOR Advisory"` headings from `parseLegacyElevatorsJson` to sentence case (`"Elevator advisory"`, `DESIGN.md §14`).        | —          | Found on `/alerts`.                                                                |
| T-14 | Format `PlanView` mobile collapsible summary time in 12-hour format (`depart 8:30 am`) instead of raw `<input type="time">` `"08:30"`.              | —          | Found on `/plan` at `390px`.                                                       |
| T-15 | Avoid leaving tall mobile `HomeView` `<ScrollReveal>` sections invisible (`opacity: 0`) before scrolling (`threshold: 0.15` on `390px`).            | —          | Left `Your stations` & `Capabilities` blank in full-page mobile renders.           |

## Backlog

Deferred by the maintainer and not assigned yet:

- Cache the map tiles on the rider's device.
- A custom domain.
- A longer promo video (15 seconds or more).
- Phase 3, the mobile app (spring 2027, PLAN.md §9).

## Done

| ID   | Task                                                                                                                          | Owner  | Landed                |
| ---- | ----------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------- |
| T-04 | Visual review of the wired web app at `390px` and `1440px` (dark & light) against live `:4100`/`:3100`; filed `T-09`..`T-15`. | Neon   | `2026-12-03`          |
| T-05 | Proofread the Privacy and Terms pages against what the app actually does.                                                     | Claude | `e1fded8`, 2026-12-03 |
| T-01 | Set up the two worktrees, `scripts/worktree.mjs`, and this file.                                                              | Claude | `3b3121c`, 2026-12-03 |
| —    | Live wiring: web ↔ backend REST and `socket.io`, `upcomingStops`, browser stop alarms, 10s map tweening, live feeds checked.  | Neon   | `3b3121c`, 2026-12-03 |
| —    | Map crowding: direction lanes, arrows sized by zoom, selected train on top, a picker when a tap lands on several trains.      | Claude | `3b3121c`, 2026-12-03 |
