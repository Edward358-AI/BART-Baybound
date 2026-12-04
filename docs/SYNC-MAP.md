# Train Sync Live Map Positioning & Target-Train Highlighting

Specification for aligning `/map` highlights and rider name pins with each rider's physical location across boarding, waiting, transfers, missed-stop recovery, and early arrivals.

---

## 1. Problem Statement

Three gaps in [map-style.ts](apps/web/src/lib/map-style.ts), [MapView.tsx](apps/web/src/components/pages/MapView.tsx), and [sync-progress.ts](packages/bart-math/src/sync-progress.ts) cause the map to diverge from where riders physically are:

1. **Premature train pins on early `Boarded` taps:** Opening `BOARDING_PROMPT` 10 minutes before departure lets riders tap `Boarded` early (especially at end-of-line terminals like Dublin/Pleasanton or Fremont). Today `deriveMapSyncHighlight` checks only `progress === "BOARDED"`, snapping the rider's badge onto a train still dwelling or not yet leaving.
2. **Waiting riders' trains aren't highlighted:** While a rider is `WAITING` or `BOARDING_PROMPT`, their approaching (or terminal-spawning) train isn't highlighted in their color at all.
3. **Transfer prompt teleports the rider off Leg 0 early:** Inside `evaluateRiderProgressTick`, entering the `T-10m` transfer prompt sets `activeLegIndex = 1` and clears `boardedTripId = null` even when Leg 0 hasn't reached the transfer station yet. And once at the transfer station, `boardedTripId` is already `null`, so tapping **"Missed stop"** after staying on Leg 0 can no longer put the rider back on Leg 0.

---

## 2. Core Model: Target-Train Highlighting vs Physical Rider Anchor

Treat **which train(s) are highlighted** and **where the rider's name tag sits** as two separate concerns derived from one shared placement helper (`deriveMapSyncHighlight` in [map-style.ts](apps/web/src/lib/map-style.ts)), using `self` (`#22D3EE` dark / `#0891B2` light) and `friend` (`#E879F9` dark / `#C026D3` light).

### 2.1 Safe boarding & `"Leaving"` rule
- **Unboarded riders (`WAITING`, `BOARDING_PROMPT`, `ASSUMED_MISSED`, `MISSED`):** Always stay anchored to their **station** until they tap `Boarded` (no speculative move onto the train when `"Leaving"` fires).
- **Early-`Boarded` riders (`BOARDED`, `ARRIVAL_PROMPT`):** Stay anchored to their boarding station **until** their assigned leg reaches `"Leaving"` at that station (latched in `departedLegTripId`) **and** that `tripId` exists in the current `trains[]` list on the map.

### 2.2 Target train highlighting (independent of `Boarded`)
Whenever a rider is still in progress (`status !== "COMPLETED"` and rider not `ARRIVED`/`LIKELY_ARRIVED`/`ASSUMED_MISSED`/`MISSED`), highlight their active leg's `tripId` (plus downstream transfer `leg.tripId`s while riding an earlier leg) in their role color **if and only if** that `tripId` is present in `trains[]`.

- **Approaching / target train (0 riders physically aboard):** Colored train arrow + subtle colored halo/ring, **with NO text label pill** on the train.
- **Occupied train (>= 1 rider physically aboard):** Colored train arrow + rider name pill (`You`, `Rider 2`, `You & Rider 2`).

### 2.3 Rider State Matrix

| Rider phase | Physical condition | Name-tag pin location | Highlighted train(s) in rider's color |
| --- | --- | --- | --- |
| **1. Pre-boarding / Early `Boarded`** | `WAITING` / `BOARDING_PROMPT`, OR `BOARDED` before `"Leaving"` latches | **Boarding station (`originStationId`)** | `leg0.tripId` (if in `trains[]`), **arrow only — no text chip** |
| **2. Departed origin (`Boarded`)** | `BOARDED` / `ARRIVAL_PROMPT` AND `"Leaving"` latched for `leg0.tripId` AND in `trains[]` | **On `leg0.tripId` train** | `leg0.tripId` **with rider name chip** |
| **3. Mid-trip approaching transfer** | Multi-leg `legIdx === 0` (even inside `T-10m` transfer window before `reachedTransfer` triggers) | **Still on `leg0.tripId` train** (if `"Leaving"` latched) | `leg0.tripId` **with name chip** + `leg1.tripId` (arrow only, no chip) when in `trains[]` |
| **4. Waiting at transfer station** | Leg 0 arrived at `transferStationId` (`reachedTransfer` or `ARRIVED`), before `leg1` `"Leaving"` + `Boarded` | **Transfer station (`transferStationId`)** | `leg1.tripId` (if in `trains[]`), **arrow only — no text chip** |
| **5. Missed transfer / final stop (`MISSED_STOP`)** | Rider tapped `"Missed stop"` (either on Leg 0/1 or within ~5 min undo window after transfer using `previousBoardedTripId`) | **Back on overshot train (`previousBoardedTripId` / `boardedTripId`)** | Overshot train **with rider name chip** |
| **6. Boarded transfer leg (`leg1`)** | `BOARDED` / `ARRIVAL_PROMPT` on Leg 1 AND `"Leaving"` latched for `leg1.tripId` AND in `trains[]` | **On `leg1.tripId` train** | `leg1.tripId` **with rider name chip** |
| **7. Missed (`ASSUMED_MISSED` / `MISSED`)** | Missed train window without `Boarded` | **Waiting / transfer station** | None for missed train; next planned replacement `leg.tripId` once replanned |
| **8. Arrived early (`ARRIVED` / `LIKELY_ARRIVED`)** | Rider reached final station while sync is still active (`session.status !== "COMPLETED"`) | **Destination / meet station** | None (rider is off the train) |

- **Same-train conflict rule:** Group riders **per physical anchor** (`stationId` or `tripId`). If Friend is already riding Train X while You wait down the line for Train X, Train X shows Friend's pill (magenta) and your station shows `You` (cyan). Once Train X reaches `"Leaving"` at your station and you've tapped `Boarded`, `You` leaves the station and merges onto Train X (`You & Friend`, cyan).

---

## 3. Edge Cases & Hard Invariants

1. **Train missing from `trains[]` (terminals & Antioch extension):**
   - Origin terminals (`DUBL`, `BERY`, etc.) before trip spawn and Antioch extension trips (`PCTR`/`ANTC`, reported under unmatched GTFS-RT IDs) are not in `trains[]`.
   - **Invariant:** Never move a rider's name tag onto `tripId` unless `trains.some((t) => t.tripId === tripId)` is `true`. Keep the tag pinned to their boarding/transfer station as fallback so a rider never disappears from the map.
2. **Shared stations with rapid headways (`EMBR`, `19TH`, `MCAR`):**
   - Matching ETD purely by platform or `"any Leaving"` would trigger on the wrong line/train 1–2 minutes ahead.
   - **Invariant:** Match `"Leaving"` by `resolveDepartures` `resolved.tripId === leg.tripId` first; only allow `lineId + platformCode + headsign` fallback at origin terminals where BART ETD omits `tripId`.
3. **Ephemeral `"Leaving"` flicker (one-way latch):**
   - BART drops `isLeaving: true` as soon as a train clears the platform.
   - **Invariant:** Once `"Leaving"` triggers for `(riderId, leg.tripId)`, latch `departedLegTripId = leg.tripId` on the server so subsequent 10s polls never snap an aboard rider back to the station mid-block. Clear the latch if `leg.tripId` changes, the rider resets (`UNDO_BOARDED`/`MISSED`), or the rider advances to the next leg after arrival.
4. **Line filter hiding Sync trains (`visibleTrains` in `map-style.ts`):**
   - Filtering `/map` to one line (e.g. Orange) currently strips out Friend's Blue/Yellow train while leaving Friend off their station.
   - **Invariant:** Keep highlighted/occupied Sync trains visible inside `visibleTrains` even when a line filter is active.
5. **Early arrivals while other riders are still in transit:**
   - Instead of skipping `ARRIVED` and `LIKELY_ARRIVED` riders completely while `session.status !== "COMPLETED"`, pin them at their final/meet station so the group sees who has already arrived. Once `session.status === "COMPLETED"`, clear all sync pins (`null`).
6. **`UNDO_BOARDED` ("Not on train yet") / `MISSED` after `"Leaving"` fired:**
   - Clear `boardedTripId`, `departedLegTripId`, and `previousBoardedTripId`, immediately moving the pin back to the waiting station and dropping the missed train's highlight on `MISSED`.
7. **Single source of truth between Map Canvas & Train Detail Sheet (`MapView.tsx`):**
   - Both `MapCanvas` (`map-style.ts`) and `MapView`'s selected-train card (`"Sync aboard: ..."` / `"Waiting to board: ..."`) and rider chip strip (`syncRidersRow`) read from the exact same `deriveMapSyncHighlight` helper so the detail card never says `"Sync aboard"` while the pin sits on a station.
8. **Avoiding terminal double-pill visual clutter:**
   - Pinning `Rider 2` to `DUBL` while highlighting `Rider 2`'s train dwelling at `DUBL` puts both elements near the terminal dot. Omitting any text chip on **unboarded** highlighted trains (drawing only the colored train arrow) prevents stacked pills while keeping station tags legible (`text-offset` clear of the dot).

---

## 4. Data Model & Detection Contract

### 4.1 Ephemeral fields on `SyncSessionRider` (4h session TTL only, zero PII)
- `departedLegTripId?: string | null` — latched `tripId` once `"Leaving"` (or post-origin live departure) is confirmed for the current leg.
- `previousBoardedTripId?: string | null` — preserves the prior leg's `tripId` for up to `UNDO_WINDOW_MS` (5 min) after arriving at a transfer station so `"Missed stop"` works even after transfer handoff (`activeLegIndex` remains on Leg 0 until `reachedTransfer` triggers, so a separate `inTransitLegTripId` field is not needed).

### 4.2 Pure `"Leaving"` helper in `bart-math` (`hasLegStartedDeparting`)
Evaluated on the existing 10s backend tick in [socket.ts](apps/backend/src/realtime/socket.ts) (no new client polling):
1. Check `deriveUpcomingStops` for non-skipped stops already past `originStopIndex`.
2. Or check `resolveDepartures(data, overlay, { stationId, estimates, now })` for `d.tripId === leg.tripId && entry.isLeaving === true` (with `lineId + platformCode + terminus` match within ±300s only when `d === null` at origin terminals `originStopIndex === 0`).
3. If live ETD is unavailable, fall back to `deriveTrainPosition` `AT_STATION` at `originStationId` within 15s of `liveDepSec` (when overlay has trips) or scheduled/live departure time `clock.timeSec >= liveDepSec`.

---

## 5. Implementation Summary

### Chunk 1 — `packages/bart-math` Pure Logic (Implemented)
- **Files:** [sync-progress.ts](packages/bart-math/src/sync-progress.ts), [sync-progress.test.ts](packages/bart-math/src/sync-progress.test.ts)
- **Changes:**
  - Added `hasLegStartedDeparting(data, overlay, etdAtOrigin, leg, ctx)`.
  - Added `departedLegTripId` and `previousBoardedTripId` to `SyncRiderProgressState`.
  - Kept `activeLegIndex` on Leg 0 until `reachedTransfer`, latched `departedLegTripId` one-way on `"Leaving"`, and preserved `previousBoardedTripId` across transfer handoffs inside `UNDO_WINDOW_MS`.

### Chunk 2 — `apps/backend` Session Tick & Progress Actions (Implemented)
- **Files:** [stores/types.ts](apps/backend/src/stores/types.ts), [sync-reconcile.ts](apps/backend/src/sync-reconcile.ts), [realtime/socket.ts](apps/backend/src/realtime/socket.ts), [routes/v1.ts](apps/backend/src/routes/v1.ts), [v1.test.ts](apps/backend/src/routes/v1.test.ts), [socket.test.ts](apps/backend/src/realtime/socket.test.ts)
- **Changes:**
  - Persisted `departedLegTripId` and `previousBoardedTripId` on `SyncSessionRider`, preserved/cleared them in `reconcileRidersWithPlan`, and updated them via `evaluateRidersStep` on the 10s tick.
  - Updated `POST /v1/sync/:code/riders/:riderId/progress` (`BOARDED`, `MADE_IT`, `UNDO_BOARDED`, `MISSED`, `ARRIVED`, `UNDO_TRANSFER`, and post-transfer `MISSED_STOP` inside `undoDeadlineMs`).

### Chunk 3 — `apps/web` Map Placement Engine & UI (Implemented)
- **Files:** [lib/types.ts](apps/web/src/lib/types.ts), [lib/map-style.ts](apps/web/src/lib/map-style.ts), [lib/map-style.test.ts](apps/web/src/lib/map-style.test.ts), [lib/sync-perspective.ts](apps/web/src/lib/sync-perspective.ts), [lib/sync-perspective.test.ts](apps/web/src/lib/sync-perspective.test.ts), [components/transit/MapCanvas.tsx](apps/web/src/components/transit/MapCanvas.tsx), [components/pages/MapView.tsx](apps/web/src/components/pages/MapView.tsx), [components/pages/SyncRoomView.tsx](apps/web/src/components/pages/SyncRoomView.tsx)
- **Changes:**
  - Upgraded `deriveMapSyncHighlight(session, myRiderId, trains?)` and `visibleTrains(..., syncTripIds)` so highlighted Sync trains bypass line filters, omit duplicate text pills when unoccupied, pin early arrivals until `COMPLETED`, stay in parity with `MapView.tsx`, and keep `"Missed stop"` available during the 5-min post-transfer undo window (`canShowMissedStop`).

### Chunk 4 — End-to-End Verification & Docs Sync (Implemented)
- Verified with `pnpm check` across all workspace packages and live visual inspection on `/map`.
