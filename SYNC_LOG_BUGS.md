# Train Sync — Live Log Bugs & Multi-User Simulation Plan

Generated from `apps/backend/logs/sync/` (`2026-12-05-DXZSJU.ndjson`, `2026-12-05-GZMKDG.ndjson`, `2026-12-05-S3FQ3L.ndjson`) and the live `S3F Q3L` screenshot.

---

## Part 1 — Bugs Found in Logs & Screenshot

### Bug 1 — Mid-transfer rider teleported back to original origin station
- **Evidence (`DXZSJU` #64 → #65):**
  - `19:29:19` (`rev=65`, `SYNC_OK`): `rider-1` (started at `DUBL`) finished Leg 0 (`1965802` at `BAYF`) and advanced to **Leg 1** (`activeLegIndex=1`, `progress="BOARDING_PROMPT"`, `boardedTripId=null`, `previousBoardedTripId="1965802"`), physically standing at `BAYF`.
  - `19:29:42` (`rev=66`, `SYNC_OK->ADJUSTED`): A rival replan teleported `rider-1` back to **`DUBL` on Leg 0** (`1965803 DUBL->BAYF 19:31:27`).
- **Root cause:** `apps/backend/src/realtime/socket.ts:778-789` copies `lockedTrip` into `syncedItinerary.request.riders` before calling `replanSync`, but never updates each rider's `origin` from `withLockOrigins`. So `replanSync` re-evaluates rivals from `rider.origin` (`DUBL`) instead of their active transfer station (`BAYF`).

### Bug 2 — Backtracking loops to satisfy the 5–8 min padding window
- **Evidence:**
  - `S3FQ3L` #36 (`18:26:36`, `rev=311`): `rider-1` waiting at `MCAR` (going north to `WCRK`) and `rider-2` coming south from `DBRK` were routed **south** `MCAR -> 19TH` (`1965203`) just to board the exact same northbound `WCRK` train (`1965299`) at `19TH` (`18:53:18`) and ride back through `MCAR` — because `MCAR` had a 13.5m wait (`withinPadding=false`) while `19TH` had a 5.7m wait (`withinPadding=true`).
  - `S3FQ3L` #19 (`18:16:55`, `rev=294`): Told `rider-1` on `19TH -> MCAR` (`1965278`) to ride `MCAR -> 19TH -> MCAR -> WCRK`.
  - `DXZSJU` #46 (`19:23:39`, `rev=47`): Told `rider-1` heading north (`DUBL -> BAYF -> 19TH -> NCON`) to go **south** `BAYF -> SHAY` (`1965466`) just to meet `rider-2`'s northbound train (`1965410`) 8 min earlier at `SHAY` and ride back through `BAYF`.
- **Root cause:** `planSync` (`packages/bart-math/src/sync.ts`) rewards `withinPadding` and earlier `meetTimeSec` without rejecting or heavily penalizing self-canceling backtrack/re-pass detours (passing through a station you already reached or left).

### Bug 3 — Live origin departure snaps backwards to schedule → premature auto-miss + zero-grace commit
- **Evidence (`DXZSJU` #67–#70, `GZMKDG` #0–#4):**
  - `DXZSJU`: `rider-2`'s `1965410` at `WARM` reported live departure `19:31:12`, then at `19:31:36` (`rev=68`) snapped **backwards** to scheduled `19:29:00` after GTFS-RT dropped the passed origin stop.
  - 19 seconds later (`19:31:55`, `rev=70`), `legDepartedStop` (`packages/bart-math/src/sync-progress.ts:397-430`) used `19:29:00 + 120s` and flipped `rider-2` to `ASSUMED_MISSED` only ~43s after the live departure.
  - **1 second later (`19:31:56`, `rev=71`)**, `anyUrgentWaiter` in `apps/backend/src/realtime/socket.ts:265-270` set `urgentCommit=true` (triggered by `rider-1`'s bogus teleported `DUBL` train being within 5 min) and committed `MISSED` immediately — wiping out `rider-2`'s 75s `"I made it"` grace window.
- **Same snap pattern in `GZMKDG` #0–#4 & #13–#20:** `1965799` at `DUBL` oscillated `18:10:00 -> 18:11:27 -> 18:10:00`; `1965800` at `DUBL` oscillated `18:30:00 -> 18:31:27 -> 18:30:00`, triggering `ASSUMED_MISSED` 38s after the live time (`18:32:05`, `rev=210`).

### Bug 4 — `ADJUSTED -> SYNC_OK` ping-pong & stale `lastChangeSummary`
- **Evidence (`S3FQ3L` #0–#25, `DXZSJU`, `GZMKDG`):**
  - Every `>=30s` schedule shift saves `SYNC_OK -> ADJUSTED`; the very next 10s poll (with `0s` shift) saves `ADJUSTED -> SYNC_OK`, bumping `revision` on quiet polls (`S3FQ3L` #0–#15 ping-ponged almost every 10–20s).
  - `S3FQ3L` #0–#25 kept `summary="rider-2 boarded their transfer train"` across 26 revisions (`18:12:14`–`18:19:00`) even after `rider-2` was back in `BOARDING_PROMPT` (`brd=null`) and the plan changed multiple times, because `ADJUSTED` in `apps/backend/src/realtime/socket.ts:1039-1050` leaves `lastChangeSummary` untouched.

### Bug 5 — `MADE_IT` + `UNDO_BOARDED`/`BOARDED` clips Leg 0 origin to next stop
- **Evidence (`DXZSJU` #7 & #17):**
  - `19:10:36` (`rev=8`): `rider-1` tapped `Missed`, then `Made it` after `1965802` left `DUBL`. `buildLockedTripsForRiders` / `planSync` re-anchored Leg 0 at `WDUB` (`19:14:35`) instead of `DUBL`.
  - When `rider-1` tapped `Not on this train?` → `Boarded` (`rev=17–18`), `departedLegTripId` reset to `null` (because `WDUB` hadn't departed yet) until the train reached `WDUB` at `19:14:20`.

### Bug 6 (Screenshot UI + Check-in Guard) — Early `Boarded` + contradictory `"On train"` copy when `departedLegTripId === null`
- **Evidence (`S3F Q3L` screenshot + #0–#17 in log):**
  - Both UI (`SyncRoomView.tsx:1625-1630`) and `POST /v1/sync/:code/riders/:riderId/progress` (`v1.ts:2315-2390`) allow `BOARDED` 10+ min early while the train is still upstream (`S3FQ3L` #0: `1965278` at `12TH` 5 min before `19TH`), and `BOARDING_PROMPT` never reverts to `WAITING` if a delay pushes departure >10 min out.
  - While `departedLegTripId === null`, `resolveRiderActiveLocation` (`apps/web/src/lib/sync-perspective.ts:138-143`) keeps showing the boarding station + `Map`, whereas `formatRiderProgressText` (`SyncComponents.tsx:437-442`) and `SyncRoomView.tsx:1693` ignore `departedLegTripId` and display `"On train · Approaching <upstream station>"`.

---

## Part 2 — Copy-Paste Prompt for Claude (Multi-User Browser Simulation)

Paste the block below into Claude Code when your `neon` dev servers are running (`3100` web / `4100` API):

```markdown
Simulate 2–4 Train Sync riders in the browser against the running dev app (port 3100) using distinct origins so each browser context gets its own localStorage/riderToken:
- Rider 1 (Host): http://localhost:3100
- Rider 2: http://127.0.0.1:3100
- Rider 3: http://100.91.114.92:3100
- Rider 4 (when needed): the Tailscale MagicDNS URL on port 3100 (or an incognito context on localhost:3100)

Important setup rules:
1. Prefer short downtown Oakland / SF core legs (e.g. 12TH, 19TH, MCAR, WOAK, EMBR, DBRK, ASHB) where trains pass every few minutes so each scenario finishes in 2–8 minutes instead of 30+ minutes.
2. Before checking in or testing delays, inspect the live departures page or wait until the next departure for that corridor is within ~5 minutes so you aren't waiting long.
3. For EVERY scenario, record: the Sync Room code, approximate timestamps (HH:MM:SS), the exact UI actions clicked, and any weird UI text / route jumps / missing buttons you observe. Do NOT edit code — we will inspect `apps/backend/logs/sync/<YYYY-MM-DD>-<CODE>.ndjson` afterward.

Run these 6 scenarios one at a time:

### Scenario A — Late `Made it` + `Not on this train?` / `Boarded` flicker (Bug 5 & early-board UI)
- Riders: R1 at `12TH`, R2 at `19TH`, Destination `MCAR` (or next northbound/eastbound common train). Wait until R1's leg is within ~3 min of departure (or just departed).
- Steps: R1 clicks `Missed` right around departure -> wait for plan update -> R1 clicks `Made it` (or `I made it`) -> wait 5s -> R1 clicks `Not on this train?` -> wait 5s -> R1 clicks `Boarded` -> set Car to `Middle`.
- Watch for: Does R1's Leg 0 origin clip to the next downstream station (`19TH` / `MCAR`), does `On train · Approaching ...` contradict the station `Map` link, and does `Car` stick across 10s ticks?

### Scenario B — Mid-transfer Leg 1 + live tick replan (Bug 1 & Bug 4)
- Riders (3 riders): R1 starts 1 stop before a transfer hub with an imminent train (e.g., `12TH` -> `19TH`, or `BAYF` -> `SANL` if fast), R2 starts 10–15 min further away (e.g. `EMBR` or `RICH`), R3 joins from a third branch (`DBRK` or `FRMT`), Destination `WCRK` or `PITT`.
- Goal: Get R1 onto Leg 0 -> reach Leg 1 (`BOARDING_PROMPT` at transfer station) while R2 and R3 are still `WAITING` / riding. Leave the tabs open through 2–3 poll ticks (30–40s). While R1 is on Leg 1, have R2 tap `Catch next` (`Ready / Catch next train`) OR `Missed`, then restore or leave.
- Watch for: Does R1 get teleported back to their original starting station (`Leg 0`), and does the top summary banner stay stuck on a stale message?

### Scenario C — Backtracking loop around `MCAR` / `19TH` (Bug 2)
- Riders: R1 already sitting at `MCAR` (destination `WCRK` or `CONC`), R2 at `DBRK` or `ASHB`. Look for a time where the wait at `MCAR` between R2's Orange train and the Antioch Yellow train is >8 min (or try changing room buffer to `2–5 min` / `5–8 min`).
- Steps: Create room -> adjust buffer tightening (`2–5` or `5–8 min`) if needed -> wait 1–2 ticks -> inspect the itinerary legs and instructions.
- Watch for: Does the planner tell R1 at `MCAR` (or R2 coming south) to overshoot/backtrack `MCAR -> 19TH` just to ride right back north `19TH -> MCAR -> WCRK` inside the padding window?

### Scenario D — Urgent-commit race wiping out `ASSUMED_MISSED` grace window (Bug 3)
- Riders: R1 with a train departing within **4 minutes** (waiting), R2 with a train departing **even sooner** (~0–2 min away).
- Steps: Neither taps `Boarded`. Let R2's train depart and pass the auto-miss threshold (`+2 min` after departure) while R1's train is within `<5 min` of departing and still `WAITING` / `BOARDING_PROMPT`.
- Watch for: Does R2 get any ~75s `"Missed train? / I made it"` grace window, or does R2 immediately snap straight to `Missed — switched to next train` on the next tick?

### Scenario E — Two riders board DIFFERENT trains on the same corridor + Host controls (Bug 6 + Slice B/D)
- Riders (3–4 riders): R1, R2, R3 on the same corridor (e.g., `WOAK`, `12TH`, `19TH` -> `ANTC` or `WCRK`).
- Steps: Wait until both R1 and R2 see `Boarded` buttons -> have R1 tap `Boarded` on one trip (when `BOARDING_PROMPT` fires) and have R2 board a *different* trip or switch to `Catch next` before boarding. Meanwhile have Host (R1) tap `Make host` on R2 -> new Host (R2) `Lock room` -> R4 tries to join the locked code (verify blocked) -> Host unlocks -> R4 joins (`4/5`). Also test a non-host requesting a destination change and Host accepting/declining it, then test a missed-stop (`Missed stop`) recovery card if someone stays `BOARDED` past destination/transfer.

### Scenario F — Simultaneous `UNDO_BOARDED` / `Missed` / Host kick during `ADJUSTED` replan (Concurrency + Rollback)
- Riders: R1 (Host), R2, R3.
- Steps: Trigger an itinerary -> R2 marks `Boarded` -> nearly simultaneously R2 clicks `Not on this train?` while R1 clicks `Catch next` or changes destination -> verify revision consistency, no ghost `carPosition`, and clean Socket.IO sync across all 3 tabs without needing a manual page refresh.
```
