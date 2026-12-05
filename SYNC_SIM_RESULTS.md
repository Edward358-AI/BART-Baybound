# Train Sync — multi-rider browser simulation results

Run by Claude against Neon's dev servers (web `3100`, API `4100` via
`https://edwardj-home-desktop.taild49d84.ts.net:4100`), scenarios from
`../BART-Baybound-neon/SYNC_LOG_BUGS.md` Part 2. No code was changed. Backend
logs for each room: `apps/backend/logs/sync/2026-12-05-<CODE>.ndjson` in the
neon worktree. All times are Pacific, 2026-12-04 (Friday evening).

## Setup notes

Each rider is a separate tab in the desktop app's built-in browser; a different
origin means separate localStorage, so a separate rider token.

| Origin | Works? | Notes |
| --- | --- | --- |
| `http://localhost:3100` | yes | |
| `http://rider2.localhost:3100`, `rider3.`, `rider4.` | yes | `*.localhost` resolves to loopback and Next treats it as local |
| `http://127.0.0.1:3100` | **no** | Page renders but never hydrates (stuck on "Loading sync …", HMR socket rejected). `apps/web/next.config.mjs` builds `allowedDevOrigins` from non-internal IPv4 addresses, which drops `127.0.0.1`. Add `"127.0.0.1"` to the list if this origin should work. |
| `http://100.91.114.92:3100` | blocked in Claude's browser | Needs a one-time site approval in the Claude desktop app (not an app bug) |
| `https://edwardj-home-desktop.taild49d84.ts.net` (`/__switch?target=neon`) | blocked in Claude's browser | Switcher works; page HTML loads but the built-in browser blocks its scripts until the site is approved (not an app bug) |

Rider cap: `/sync` says "Up to 4 riders", rooms show `x/4`, and the backend
enforces 4 (`MAX_RIDERS_PER_SYNC_SESSION = 4`), but `sync-rework.md` and the
scenario spec describe a 5-rider room. Confirm which is intended (see E-2).

## Scenario A — late `Made it` + `Not on this train?` / `Boarded` (Bug 5, Bug 6)

Room **X8ZCQ3**. R1 (Host) at `12TH` on `localhost`, R2 at `19TH` on
`rider2.localhost`, destination `MCAR`, default 5–8 min buffer. Plan: Orange →
Richmond trip `1965410` (R1 12TH 8:13 pm sched, live ~20:13:29 with +149 s; meet
19TH 8:15; MCAR 8:18).

| Time | Action | What the UI showed |
| --- | --- | --- |
| 20:11:5x | R2 joins | Plans instantly: Orange 1965410, R1 board 12TH 8:13, R2 19TH 8:15, arrive MCAR 8:18 |
| 20:13:35 | R1 taps `Missed` (train arriving at 12TH) | Instantly "Switched to next train" → Yellow → Antioch 8:14 pm 12TH Pl. 3, meet 19TH 8:15 (R2's leg also moved to Pl. 3). Button `I made the earlier train` appears |
| 20:13:46 | R1 taps `I made the earlier train` | Back on Orange 1965410, but **group route now starts R1 at `19TH` 8:15 Pl. 1, not `12TH`** (Bug 5 reproduced). **R1's main card: "8:18 pm MacArthur · Arriving now · Exit at MacArthur"** while the train is still at 12TH (new, see A-3). Tab title went "Arrive in 5 min" → "Arriving now" within 3 s. R1's own rider row: "On train · At 12th Street / Oakland City Center · +2m · Track". R2's view of R1: "On train · Approaching 19th Street Oakland · +2m · Track" |
| 20:14:03 | R1 taps `Not on this train?` | **R1 now "At 19th Street Oakland · boarding soon"**, with a Map link to 19TH and "Board in 2 min" at 19th Street. R1 never reached 19TH (teleported forward; follows from the clipped origin) |
| 20:14:16 | R1 taps `Boarded` | Card again "Arriving now · Exit at MacArthur" (MCAR is 4 min away). **Rider row "On train · Approaching 19th Street Oakland · +2m" with a station `Map` link (`/map?station=19TH`), not `Track`**, in both R1's and R2's views (Bug 6 contradiction reproduced) |
| 20:14:29 | R1 sets Car → `Middle` | Stuck across ≥15 s of ticks; R2 sees "· Middle car" on R1's row. Car behaves correctly |
| 20:15:02 | R2 taps `Boarded` (train at 19TH) | R2's card also "Arriving now · Exit at MacArthur" (tab title "Arrive in 4 min" → "Arriving now" in 4 s). **`Missed stop` button visible on both cards while the train is at 19TH**, before the destination. Both rows now "On train · At 19th Street Oakland · +2m · Track" |
| 20:15–20:18 | (riding) | Cards stayed on "Arriving now" the whole ride. GTFS-RT kept `nextStationId=19TH` until MCAR (train dwelt/was reported at 19TH ~3 min) |
| 20:18:41 | train at MCAR | Both rows "On train · At MacArthur · +2m"; group route times updated to actual 19TH 8:14 |
| 20:18:5x | R1 then R2 tap `Arrived` | "Everyone arrived · All riders reached MacArthur", `Sync the ride back` offered. Group route still shows R1 starting at 19TH |

### Findings

- **A-1 (Bug 5, confirmed):** after `Missed` → `I made the earlier train`, R1's
  Leg 0 starts at the next stop (`19TH`) instead of `12TH`.
- **A-2 (Bug 5/6 follow-on, confirmed):** `Not on this train?` then places R1
  *at* the clipped station (`19TH`, "boarding soon"), a station R1 never reached.
- **A-3 (new):** "Arriving now · Exit at MacArthur" shows on the main card as
  soon as a rider is on the train, ~4 min before the 8:18 arrival, for both R1
  and R2. Here the remaining leg was a single hop (19TH → MCAR), so the card may
  be keying "arriving" off "next stop is the exit stop" rather than time.
- **A-4 (new):** `Missed stop` appears right after boarding, while the train is
  still one stop before the destination.
- **A-5 (Bug 6, confirmed):** "On train · Approaching 19th Street Oakland" next
  to a station `Map` link while `departedLegTripId` is null.
- **Car picker:** OK (sticks, propagates).

## Scenario B — mid-transfer Leg 1 + live tick replan (Bug 1, Bug 4)

Room **CJKPNT**. Destination `WCRK`. R1 (Host) at `LAKE` on `localhost`, R2 at
`EMBR` on `rider2.localhost`, R3 at `DBRK` on `rider3.localhost`.

| Time | Action | What the UI / server showed |
| --- | --- | --- |
| 20:19:5x | R1 creates room | |
| 20:20:2x | R2 joins | Plan: R1 Blue → Daly City LAKE 8:20 Pl. 2 → transfer WOAK; R2 Yellow EMBR 8:22; meet WOAK 8:29 → WCRK 8:55 |
| 20:20:43 | (check) | Blue `1965804` had already left LAKE (next WOAK 20:25:21) but R1's card still said "Board in 1 min" at Lake Merritt |
| 20:20:52 | R1 taps `Boarded` | "Plan updated · R1 boarded their train · On board to West Oakland · transfer around 8:25 pm". `Missed stop` visible right after boarding again (A-4) |
| 20:21:30 | R3 joins at DBRK | Replan: meet `12TH` 8:53 → WCRK 9:15. R2 moved to Yellow EMBR 8:41; R3 Orange → Berryessa DBRK 8:37 → transfer 12TH. **R1 (locked on the Blue): "Transfer at West Oakland to Red at 8:38 (13 min buffer)" → "Transfer at 12TH to Yellow at 8:53 (12 min buffer)"**. R2's Yellow passes WOAK ~8:48, so R1 could board it at WOAK directly; the planner adds a needless Red leg (B-3) |
| ~20:25:35 | Blue arrives WOAK | |
| ~20:26:01 | (tick) | R1 tab title "transfer in 12 min" (on Leg 1 at WOAK) |
| ~20:26:11 | (tick, no rider action) | **Tab title "Plan updated · board in 24 min". R1 is back at `LAKE` on Leg 0: "Board Orange (Richmond) at Lake Merritt Pl. 2 at 8:49 pm" → transfer 19TH (1 min buffer) → WCRK.** All three tabs show R1 "At Lake Merritt · awaiting train" |
| 20:26:52 | (server) | `GET /v1/sync/CJKPNT`: rev 19, `SYNC_OK`, rider-1 `origin=LAKE`, `activeLegIndex=0`, `progress=WAITING`, `boardedTripId=null`, `previousBoardedTripId=null`. **`lastChangeSummary` still "R3 joined from Downtown Berkeley"** |
| 20:27:07 | R2 taps `Catch next train` | rev 20, summary "R2 is catching the next train" (updated correctly). Plan: R2 Yellow EMBR 9:01, meet **WOAK** 9:08 → WCRK 9:35; R1 LAKE 8:59 (still the teleported origin). "Switch available in 27s" cooldown shown |
| 20:27:2x | (inspect R3 steps) | **R3: Orange DBRK 8:37 → MCAR, transfer MCAR Pl. 2 → Pl. 4 to (southbound) Yellow 8:44 (1 min buffer) → transfer WOAK Pl. 1 → Pl. 2 to Yellow (Antioch) 9:08 (15 min buffer) → WCRK 9:35.** R3 passes MCAR twice; waiting at MCAR for the same 9:08-from-WOAK Yellow (~9:17 at MCAR) arrives at the same 9:35 |

### Findings

- **B-1 (Bug 1, confirmed, worse than in the logs):** with R1 at the transfer
  station on Leg 1, an ordinary live tick (no rider action) replanned R1 from
  their original origin. The server reset R1 completely: `origin=LAKE`, Leg 0,
  `WAITING`, `boardedTripId` and `previousBoardedTripId` both null, so even the
  record that R1 rode the Blue is gone.
- **B-2 (Bug 4, confirmed):** that teleport replan left `lastChangeSummary` at
  "R3 joined from Downtown Berkeley". A tap-driven change (`Catch next`) did
  update it.
- **B-3 (Bug 2 family, new instance):** while R1 sat at WOAK waiting for the
  group's Yellow (which stops at WOAK), the plan sent R1 on an extra Red leg to
  12TH to wait 12 min there instead.
- **B-4 (Bug 2, confirmed):** after `Catch next`, the meet moved to WOAK and R3
  got a MCAR → WOAK → MCAR backtrack loop (two transfers, one with a 1-min
  buffer) instead of waiting at MCAR. R1 was likewise sent west LAKE → WOAK to
  ride back east. The planner seems to optimize for the earliest station where
  everyone is aboard, which drags riders upstream of the natural meet.
- **B-5 (minor):** after the train left the origin, the waiting card still
  counted down "Board in 1 min" at that origin until the rider tapped.

## Scenario C — backtracking around `MCAR` / `19TH` (Bug 2)

Room **NV34BP**. R1 (Host) at `MCAR`, R2 at `ASHB`, destination `WCRK`. Room
settings show Auto mode **"Meet ASAP"** selected (vs "Fastest") by default.

| Time | Action | Plan |
| --- | --- | --- |
| 20:28:5x | R2 joins | R2 Orange → Berryessa ASHB 8:40 → transfer MCAR Pl. 2 → Pl. 3 to Yellow 8:58 (16 min buffer); R1 boards Yellow at MCAR 8:58; WCRK 9:15. No backtrack |
| 20:29:28 | Host sets buffer to Tight 2–5 min | Plan unchanged (R2 still 16 min at MCAR, outside 2–5). No backtrack, even though riding south to 12TH (arr ~8:48) and catching the same Yellow there (8:53, ~5 min) would fit the window |

- **C-1:** not reproduced with this exact setup. The loop did reproduce in
  Scenario B (B-4) once the meet moved upstream to WOAK, so the trigger looks
  like "Meet ASAP" choosing an upstream meet station rather than the buffer alone.

## Scenario D — urgent-commit race vs `ASSUMED_MISSED` grace (Bug 3)

Room **T8TECK**. R1 (Host) at `MCAR`, R2 at `12TH`, destination `ASHB`. Plan:
Orange → Richmond `1965411`, R2 12TH 8:33 (sched 8:32), R1 MCAR 8:39, ASHB 8:41.
Neither rider tapped anything. A 5 s poller in R2's tab logged
`GET /v1/sync/T8TECK`, `GET /v1/trains/1965411` and R2's screen.

| Time | Rev / status | What happened |
| --- | --- | --- |
| 20:31:16 | rev 4 `SYNC_OK` | **Both riders `BOARDING_PROMPT`; R1's train is ~8 min from MCAR** (early boarding prompt, Bug 6) |
| ~20:33:26 | | Train's live 12TH time; by 20:33:56 its next stop is 19TH (departed 12TH) |
| 20:33:56 | rev 6 `ADJUSTED` | Summary still "R2 joined from 12th Street…" (Bug 4). R2's card still "board in 1 min" after the train left (B-5) |
| 20:34:06 | rev 7 `SYNC_OK` | R2 → `ASSUMED_MISSED`. Card: "Missed train? · **Looks like you missed the 8:32 pm train**" with `I actually made it` / `Switch to next train`. Only ~40 s after the live departure; 8:32 sched + 120 s = 20:34:00, so the timer ran from the schedule |
| 20:34:11 | rev 8 `ADJUSTED` | **5 s later** the server committed the miss: "R2 missed the train — switched to the next departure". R1 → `WAITING`, R2 → `WAITING` then `BOARDING_PROMPT` (rev 9). R1's train was ~4 min from MCAR, so `urgentCommit` fired. R2's card: "**Board at 8:42 pm instead of 8:40 pm.** Same train as the group", Red → Richmond 12TH 8:42; an `I made the earlier train` button remains |

### Findings

- **D-1 (Bug 3, confirmed):** the `ASSUMED_MISSED` prompt lasted ~5 s
  (20:34:06 → 20:34:11) before an urgent commit, instead of the 75 s grace.
- **D-2 (Bug 3, confirmed):** auto-miss fired ~40 s after the live departure
  because it counted +120 s from the scheduled 8:32, not the live ~8:33:26.
- **D-3 (new):** the plan-updated copy said "Board at 8:42 pm instead of
  8:40 pm" to R2, whose previous boarding time was 8:32/8:33. "8:40" looks like
  some other rider's or leg's time.
- **D-4 (Bug 6, confirmed):** `BOARDING_PROMPT` was already set for R1 ~8 min
  before the train reached R1's station.

## Scenario E — Host controls, lock, destination request, missed stop

Room **T8TECK** again (picked up after D). R1 (Host) at `MCAR` (localhost),
R2 at `12TH` (rider2.localhost), R3 joined from `19TH` (rider3.localhost),
R4 from `MCAR` (rider4.localhost). Destination `ASHB`. Group plan: Red →
Richmond `1965710`, meet MCAR 8:48, ASHB 8:50. A 5 s poller in R1's tab
logged `GET /v1/sync/T8TECK` and `GET /v1/trains/1965710`; rev details
below come from that and from the room's NDJSON log.

| Time | Rev / status | What happened |
| --- | --- | --- |
| 20:37:30 | | R3 joined from 19TH. Riders (3/4) |
| ~20:38 | | R1's card: "**Board at 8:48 pm instead of 8:46 pm.** Same train as the group" (see D-3 update) |
| 20:39:16 | rev 17 `SYNC_OK` | R1 → `Manage R2` → `Make host`. One tap, no confirm. Summary "R2 is now the host"; Host chip moved in every tab; R1 lost Nudge/Make host/Remove |
| 20:39:40 | rev 18 | R2 (new Host) → Room settings → `Lock`. "R2 locked the sync room" |
| ~20:40 | | R4 opened the link: no join form, banner "**This sync is locked by the host (read-only view).**", Riders (3/4) · Locked |
| 20:40:18 | | Direct `POST /v1/sync/T8TECK/join` from R4's origin → **403** `{"error":"This sync is locked by the host"}` (server-side check holds) |
| 20:40:29 | rev 19 | R2 → `Unlock`. R4's open tab switched to the join form live (no reload) |
| 20:40:52 | rev 20 `SYNC_OK` | R4 joined from MCAR → **Riders (4/4)**. All four riders' progress dropped from `BOARDING_PROMPT` to `WAITING` for one revision (back next tick) |
| 20:41:30 | rev 22 | R3 (non-host) → Room settings → Destination `Suggest` → Downtown Berkeley → `Send to host`. Pending request "Same meet train (same time)". R3 sees "R3 suggested Downtown Berkeley" + `Cancel request`; Host sees `Approve & replan` / `Decline` |
| 20:41:52 | rev 23 | R2 → `Decline`. "R2 declined R3's destination request"; destination stays ASHB. **R3's screen shows nothing** — the card just disappears |
| 20:42:40 | rev 24 | R2 `Boarded` 1965710 at 12TH (train at 0 min) |
| 20:43:09–24 | rev 26–28 | `ADJUSTED` → `SYNC_OK` → `SYNC_OK`, no taps, summary still "R2 boarded their train" (Bug 4) |
| 20:43:38 | | Departures said 1965710 was **2 min** from 19TH |
| 20:44:44 | rev 33 `ADJUSTED` | Train already past 19TH; R3 auto `ASSUMED_MISSED`: "R3 hasn't confirmed boarding (assumed missed) — backup plan ready" |
| 20:44:52 | rev 34 | Committed: "R3 missed the train — switched to the next departure". R1/R3/R4 → Orange `1965412`, meet MCAR 8:58; R2 (on board) told to wait at MCAR. R3's card: "**Board at 8:55 pm instead of 8:54 pm.** Same train as the group" |
| ~20:45:11 | rev 36 | R3 → `I made the earlier train`: "R3 made the original train — restored group plan" (back to 1965710, meet MCAR 8:48) |
| 20:45:14 | rev 37 | **R2 and R3 already `ARRIVAL_PROMPT`**, train still before MCAR (~6 min from ASHB). R3's card: "Arriving now · Exit at Ashby". Group route shows **every rider's first row as "8:48 pm MacArthur"**, incl. R2 (boarded 12TH) and R3 (19TH) |
| 20:46:54 / 59 | rev 42 / 44 | R1 and R4 `Boarded` at MCAR (train ~1 min out). R1 was `ARRIVAL_PROMPT` 5 s later. R1/R4 rows: "On train · Approaching MacArthur" |
| **20:48:10** | **rev 50 `ADJUSTED`** | **No taps.** Train left MCAR (next stop = ASHB, the destination). Plan flipped from `same-train` MCAR→ASHB to `nexus-board`, meet **DBRK**: every rider's legs became Red 1965710 **ASHB→DBRK**, then Orange 1965472 **DBRK→ASHB** (8:57 → 8:59). Summary still "rider-4 boarded their train" |
| 20:50:52–53 | rev 58–60 | R1 and R3 tapped `Arrived` at ASHB (the real destination, train at 0 min). Server: "**R1 reached Downtown Berkeley**", "**R3 reached Downtown Berkeley**", both → leg 1. R1's card: "Get off at Downtown Berkeley at 8:52 pm · Board Platform 2 · Transfer at Downtown Berkeley · Platform 2 at 8:57 pm — did you board? · Arrive Ashby at 8:59 pm"; R1 listed "At Downtown Berkeley · transferring soon"; group route rows all "8:49 pm Ashby → 8:57 pm Downtown Berkeley (together) → 8:59 pm Ashby" |
| 20:53:12 | rev 68 | Train passed DBRK (next NBRK). R2 and R4 never tapped Arrived, yet were **auto-advanced to leg 1** (`boardedTripId` null, `previousBoardedTripId` 1965710). `missedStopRecovery` stayed `null` |
| **20:53:43** | **rev 69 `ADJUSTED`** | **No taps.** Every rider teleported to their **original origin** — R1 MCAR, R2 12TH, R3 19TH, R4 MCAR — all `BOARDING_PROMPT` on Orange `1965412`, meet MCAR 8:59, ASHB 9:01. R4 (really on a Red train north of DBRK) sees "Board in 5 min · MacArthur" |

### Findings

- **E-1 (works):** Make host, Lock, Unlock, the locked read-only view, the
  server 403 on a locked join, the live lock→join-form switch, and
  suggest/decline all work and sync across all four tabs.
- **E-2 (spec mismatch):** the room caps at **4** riders
  (`MAX_RIDERS_PER_SYNC_SESSION = 4` in `apps/backend/src/routes/v1-context.ts`),
  so the spec's "R4 joins (4/5)" can't happen; R4 made it 4/4 (full). The
  5-rider limit in `docs/sync-rework.md` doesn't match the code or the
  "Up to 4 riders" copy.
- **E-3 (new):** the rider whose suggestion is declined gets no message; the
  request card silently vanishes ("R2 declined…" only lives in
  `lastChangeSummary`, which an `In sync` screen doesn't show).
- **E-4 (new, minor):** `Make host` hands over the room in one tap with no
  confirm and no undo.
- **E-5 (new, minor):** a join resets every rider's progress
  (`BOARDING_PROMPT` → `WAITING`) for one revision, so R2 briefly read
  "awaiting train" 1 min before departure.
- **E-6 (Bug 1 + Bug 2, severe):** when the shared train's next stop *is* the
  destination, a background tick re-plans from that stop and produces a loop
  past the destination and back (ASHB→DBRK→ASHB). Riders who then tap
  `Arrived` at the real destination are logged as reaching the loop's far end
  and shown a transfer. Looks like the rider's live position is clipped to
  the train's next stop, so origin = destination and RAPTOR finds the loop.
- **E-7 (Bug 1, severe, same as B-1):** after the group had ridden and
  arrived, a tick reset every rider to `rider.origin` (the join station),
  wiping the whole trip. `origin` never advances during the trip, so any
  replan that loses `boardedTripId` / `previousBoardedTripId` falls back to it.
- **E-8 (missed stop not reachable passively):** riding past a leg's end
  without tapping does not create a missed-stop recovery; the server assumes
  you got off (auto-advance at rev 68). The `Missed stop` button exists on
  R1/R2's cards while on board, but I didn't tap it here because E-7 wiped
  the state first.
- **E-9 (A-3/Bug 6 again):** `ARRIVAL_PROMPT` set right after boarding (R1 was
  in it 5 s after tapping `Boarded`, before the train reached R1's own
  station), and "Arriving now · Exit at Ashby" ~6 min early.
- **E-10 (Bug 5 again):** after `I made the earlier train`, the group route
  clipped R2's and R3's first rows to "8:48 pm MacArthur".
- **E-11 (Bug 3 again):** BART's departures said 2 min, the train left 19TH
  26–66 s later, R3 went `ASSUMED_MISSED` (20:44:44) and the miss was
  committed **8 s** later (20:44:52), same short window as D-1.
- **D-3 update:** "Board at X instead of Y" compares the live time with the
  **scheduled time of the same new train** (8:48 vs sched 8:46; 8:55 vs sched
  8:54), not with the rider's previous plan.

## Scenario F — concurrent undo / Catch next / destination change / kick

New room **7YDLXV** (created 20:55:44). R1 (Host) at `MCAR` (localhost), R2
at `12TH` (rider2.localhost), R3 at `19TH` (rider3.localhost), destination
`DBRK`. Plan: Red → Richmond `1965711`, R2 12TH 9:05, R3 19TH 9:07, R1 MCAR
9:11, DBRK 9:15. A 2 s poller in R1's tab logged the session incl.
`carPosition`; exact times below are from the room's NDJSON log. "Back to
back" = two clicks in different tabs in one browser batch, ~0.5 s apart
including overhead.

| Time | Rev | What happened |
| --- | --- | --- |
| 20:57:06 | rev 6 | R2 `Boarded` 1965711 while the train was **9 min** from 12TH; accepted ("Arrive in 18 min") |
| 20:57:16 | rev 7 | R2 car → `#3`: "R2 is in Car 3 of 5", `carPosition {mode:car, car:3, totalCars:5}` |
| **Race 1** 20:57:36.389 | rev 9 | R2 `Not on this train?` → "rider-2 marked not on train yet"; R2 `WAITING`, `boardedTripId` null, **`carPosition` null** |
| 20:57:36.521 (+132 ms) | rev 10 | R1 `Catch next train` → "R1 is catching the next train"; R1 `skippedTripId` 1965711; whole group moved to Orange `1965413` (12TH 9:12, 19TH 9:14, MCAR 9:18, DBRK 9:23) |
| 20:58:37.596 | rev 11 | **Race 2:** R3 `Catch next train` → R3 skips 1965413; group → Red `1965712` |
| 20:58:37.692 (+96 ms) | rev 12 | R1 Room settings → Destination → North Berkeley → `Save destination`: "R1 changed destination to North Berkeley". Kept R3's skip; legs now end at NBRK on 1965712 |
| 20:59:00.566 | rev 13 | R1 `Manage R3` → `Remove` → `Remove` (two-step confirm). "R3 was removed by R1". R3's skip went with R3, so the plan reverted to Orange 1965413 (MCAR 9:18 → NBRK 9:26). R3's open tab switched live to "**Sync ended · You were removed from this sync by R1.**" |

### Findings

- **F-1 (works):** revisions stayed strictly increasing (6→7→…→13), each
  action got its own revision, nothing was lost or applied twice, and all
  three tabs showed the same plan as the server after every step with no
  reload. The progress/settings handlers are fully synchronous (no `await`),
  so Node serializes them; the client drops socket payloads with
  `revision < current` (`apps/web/src/lib/use-sync-room.ts`).
- **F-2 (works):** no ghost `carPosition`. `Not on this train?` cleared it
  server-side in the same revision, and when R2 tapped `Boarded` again at
  21:04:45 (rev 17) the car picker read "Not set" and the server had
  `carPosition: null`.
- **F-7 (new, likely real bug):** `Catch next train` didn't stick. R1 skipped
  Red 1965711 at rev 10; at **rev 15 (21:03:24, `ADJUSTED`, no taps)** the
  group was put back on 1965711 and R1's `skippedTripId` was cleared. By then
  1965711 was running later (MCAR 76318 s vs 76267 s when skipped). Guess:
  the skip is enforced as a departure-time floor (`skippedDepartureSec` /
  `earliestDepartureSec`), so once the skipped train slips later it
  qualifies again; the `BOARDING_PROMPT` branch then calls `clearSkipState`
  (`packages/bart-math/src/sync-progress.ts` ~L600–613). Summary stayed
  "R3 was removed by R1" (Bug 4).
- **F-3 (Bug 6 again):** `Boarded` was accepted 9 min before the train reached
  the rider's station, with no plausibility check against the live train.
- **F-4 (new, minor):** after removal, R3's browser-tab title still said
  "In sync · board in 28 min" while the page said "Sync ended".
- **F-5 (design question):** one rider's `Catch next train` moves the whole
  group to the next train (R1's at rev 10, R3's at rev 11). Only R1's card
  showed a cooldown ("Switch available in 15s"); R3 could still trigger
  another group move 60 s later.
- **F-6 (not hit):** I didn't land the kick inside an `ADJUSTED` window; the
  room was `SYNC_OK` at rev 13 (the kick came 23 s after the destination
  change because the Room settings sheet covered the rider row and had to be
  closed first, same overlay issue as in E).

## Maintainer's bugs 1–3 (re-run 2026-12-04, 22:29–22:50)

Same setup, Neon's servers on `3100` / `4100`. Rooms: `DZQK36` (A at 12TH,
B at 19TH → WCRK), `VY68GF` (C1 at 12TH, C2 at 19TH → WCRK), `MJ2KGJ` (A3 at
FTVL, B3 at DBRK → WCRK), `ACZV9S` (D1 at FTVL, D2 at DBRK → WCRK).

### Bug 1 — early `Boarded` + "On train · Approaching <upstream>": **reproduced**

- `DZQK36` rev 4 (22:31:08): A tapped `Boarded` in the 10-min window while
  `1965291` was between West Oakland and 12TH. `departedLegTripId` stayed
  `null`. A's row: "On train · Approaching 12th Street / Oakland City Center ·
  +2m" + `Map`; bottom bar "On board · Next 12th Street / Oakland City Center";
  step 1 struck through.
- \>10-min case, `VY68GF` rev 3 (22:36:09): `POST …/progress {"action":"BOARDED"}`
  for C1 **17 min** before `1965292` was due at 12TH → `200`. Train was at
  Civic Center. Both riders' screens: "On train · Approaching Civic Center / UN
  Plaza · +2m"; C1's bar "On board · Next Civic Center / UN Plaza"; title
  "Arrive in 40 min".
- Also hit along the way: `ACZV9S` accepted `BOARDED` for D2's transfer train
  33 min early ("Approaching Daly City"), and `DZQK36` B after a normal
  in-window tap showed "Approaching West Oakland" while standing at 19TH.
- Cause: the `BOARDED` case in `apps/backend/src/routes/sync-progress.ts`
  (~L186) has no time or train-position check. `riderStatusText` in
  `apps/web/src/components/transit/SyncComponents.tsx` (~L509–515) prints
  `liveTrainStatus.nextStationId` without checking whether the train has
  reached the rider's station yet.

### Bug 2 — same-platform transfer: **reproduced, by a different path**

`DZQK36`, following the spec's steps:

| Time | Rev | What happened |
| --- | --- | --- |
| 22:31:08 | 4 | A `Boarded` `1965291` at 12TH (a train that goes straight to WCRK) |
| 22:31:32 | 5 | B `Missed` → A's plan became a **backtrack loop**: stay on `1965291` to ROCK Pl. 1 (22:41), cross to ROCK Pl. 2 southbound `1965214` back to 19TH Pl. 2 (22:49), board `1965292` at 19TH Pl. 3 (22:55). Group route hid the loop. |
| 22:41:49 | 34 | A auto-advanced to leg 1 (`BOARDING_PROMPT` for the southbound train) without tapping anything |
| 22:41:57 | 35 | `ADJUSTED`: loop dropped; A now **waits at Rockridge Pl. 1 for `1965292` at 23:01**, the platform A's train arrived on. Screen: "Rockridge · Platform 1 · Board in 19 min". |
| 22:45:29 | 38 | B `Boarded` `1965292` (step 3) → plan unchanged, same-platform wait stands |

So the end state matches the spec (get off a train already going to the
destination, wait on the same platform for Train 2). It happened at Rockridge
rather than MacArthur/19TH, and before B's `Boarded`. The first ~10 min were
the Neon Bug 2 backtrack loop instead. Why the loop won: alighting at 19TH at
22:34 meant a 21-min wait, which `computePaddingPenalty`
(`packages/bart-math/src/sync-scoring.ts` ~L100–114) penalises as over the
5–8 min padding. The loop arrived at 19TH 6 min early, inside padding, so it
scored better.

### Bug 3 — stale "<Rider> boarded their transfer train" over a leg-0 plan: **reproduced**

- `ACZV9S`, via the API steps in the spec, with D2's token: `BOARDED` (rev 3,
  leg 0) → `ARRIVED` (rev 4, `activeLegIndex` 1) → `BOARDED` (rev 5, "D2
  boarded their transfer train"), all at 22:42:48. Then host `POST /plan {}`
  (rev 6, 22:42:53): D2's DBRK leg dropped, origin 19TH, **`activeLegIndex`
  0**, summary still "D2 boarded their transfer train".
- Revs 7 and 8 (22:42:59, 22:43:07) were live `ADJUSTED` ticks with D2 still
  at `activeLegIndex` 0 and the same summary. `SyncRoomView.tsx` (~L372) shows
  `lastChangeSummary` while the status is `ADJUSTED`/`BROKEN`, so this is when
  the stale line is on screen.
- Seen on screen at rev 20 (22:47:40, live `ADJUSTED`, D2 still at
  `activeLegIndex` 0). D2: "Plan updated · On board to Walnut Creek · arrives
  11:35 pm." then **"D2 boarded their transfer train"**. D1: "Plan updated ·
  Board at 11:05 pm instead of 11:04 pm. Same train as the group." then the
  same stale line.
- After the manual `/plan` the room was `SYNC_OK`, so the stale summary was
  stored but hidden. The manual `/plan` alone does not show it; a live
  `ADJUSTED` does.
- The same carry-over happens with other summaries: `DZQK36` kept "B missed
  their train — updated sync plan" through revs 6–37 (four `ADJUSTED`
  replans); `MJ2KGJ` kept "B3 reached 19th Street Oakland" through revs 10 and
  12. Cause: `/plan` in `apps/backend/src/routes/sync.ts` (~L1458) never sets
  `lastChangeSummary`; the tick save in `apps/backend/src/realtime/socket.ts`
  (~L1301) carries `workingSession.lastChangeSummary` forward.
- `MJ2KGJ` showed the leg-index reset happening naturally: a live `ADJUSTED`
  at 22:40:58 (rev 12) moved B3 from `activeLegIndex` 1 to 0 (origin DBRK →
  19TH, leg 0 dropped) while B3 was waiting at 19TH, before any `Boarded` tap.
