# Disruptions on the map

**Status:** designed with the maintainer on 2026-12-03 (`T-29`). The look was picked from
mockups in that session. Partly built: see §7 for what's done and what's left. [`PLAN.md`](PLAN.md) covers scope and status, and
[`DESIGN.md`](DESIGN.md) covers the look of everything else. This file covers how the map shows
closures and delays on its own.

## 1. Why

When part of BART stops running, or trains back up, riders today have to open Alerts and read
BART's text to learn where. The map already knows where every train is and what the schedule
says should run. It should show the trouble spot by itself.

Two things make this hard:

- **BART's alerts are plain text.** They come with no stations or lines attached, so the app
  can't draw from them reliably.
- **The live feed is noisy.** One odd train or a short gap in the feed must not paint half the
  map.

So the marks come from the schedule and the trains, which are structured data. Alert text is
used only to label a mark and to link to the full notice.

## 2. Goals, non-goals, anti-goals

**Goals**

- The map marks a closed stretch of line, and a stretch where trains are running late, with no
  one entering anything.
- Each late train shows how late it is.
- Stations with an elevator out show it.
- Marks appear and clear cleanly. They don't flicker on and off, and they don't hang around
  after the trouble ends.

**Non-goals**

- Scoping alerts to a planned trip (a separate follow-up).
- Banners on the departure board.
- Keeping a history of past disruptions.
- Reading BART's alert text with an AI model.
- Showing tomorrow's planned closures on today's map. That's what Alerts and BART's planned
  notices are for.

**Anti-goals** (failures even if everything technically works)

- A false alarm: a mark where trains are running normally. This is worse than a missed mark.
- A holiday schedule shown as a shutdown.
- Marks drawn from data the server knows is stale.
- The map breaking, or trains disappearing, because the disruption math failed.
- Transit logic in the web app or backend instead of `bart-math` (AGENTS.md rule 4).
- Stations or lines hard-coded anywhere.

## 3. What riders see

| Mark          | Look                                                                                                                                                                                            | Shows when                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| No service    | The stretch fades to a dashed ghost of the line: the line's color, dashed, at about 35% opacity, with the solid line hidden under it.                                                           | A closure (§4.3)                                        |
| Delayed       | A soft `--signal-attention` glow under the stretch. The line itself stays solid.                                                                                                                | A delayed stretch or a held train (§4.3)                |
| Label chip    | A small `--surface-2` chip with a `--border-strong` outline beside the stretch, one per disruption.                                                                                             | With every stretch mark                                 |
| Minutes badge | A "+12" pill beside a train's arrow: `--surface-2` fill, `--signal-attention` outline and text. It moves with the train.                                                                        | Any live-tracked train 3 or more minutes late           |
| Elevator out  | A 14 px badge on the station circle's top-right corner: `--surface-2` circle, 1 px `--text-1` ring, elevator up/down arrows, and a line from its top-right to its bottom-left like a "no" sign. | A station with an elevator alert (`source: "elevator"`) |

Light theme uses the same tokens, so the glow and badge text become `#6e56cf`.

**Chip text** is written by the app from the disruption's fields, never copied from BART:

| Case                              | Chip                                        |
| --------------------------------- | ------------------------------------------- |
| Whole line off for the day        | "No Red trains today"                       |
| Part of a line, trains back later | "No trains Daly City–24th St until 7:12 am" |
| Part of a line, not back today    | "No trains Daly City–24th St today"         |
| Any closure with a bus bridge     | adds ", bus bridge"                         |
| Delay in one direction            | "Yellow to SFO, ~10 min late"               |
| Delay in both directions          | "Yellow, ~10 min late"                      |
| Held train                        | "Yellow train held near Concord"            |

A Downtown Oakland sketch, with the Yellow line late toward SFO and an elevator out at 12th St:

```
            19th St ●
                    ║░
           12th St ●⊘    ← elevator badge on the corner
                  ░║░
                 ░░║░░   ← lavender glow under the Yellow stretch
                   ▼ [+12]          ┌──────────────────────────────┐
                   ║                │ Yellow to SFO, ~10 min late  │
          W Oakland ●               └──────────────────────────────┘
```

**Tapping:**

- A chip or a marked stretch opens Alerts, scrolled to the matched alert if there is one.
- An elevator badge opens that station's page, which already lists the elevator notice.
- A train under a mark still opens its own card first. Trains win every tap.

**Crowding:** chips and minutes badges hide when they'd overlap something, like station labels
do. Trains and elevator badges never hide. With a line filter on, marks on filtered-out lines
fade like the lines themselves, and their chips hide.

**One stroke per line:** the map draws each line once, not once per direction. A delay in one
direction glows the whole stroke for that stretch, and the chip names the direction.

## 4. How it's built

### 4.1 Approaches considered

**What to draw** (picked with the maintainer from mockups):

1. **Mark the affected stretch (picked).** Fade a closed stretch, glow a late one, and put a
   chip beside it. It shows where the trouble is at a glance.
2. **Color the trains by lateness.** Rejected: the maintainer found a color scale hard to read.
   The minutes badge replaces it.
3. **Pins at stations.** Kept only for elevators, as the corner badge.

**Where the logic runs:**

1. **A pure `bart-math` function, run once per update by a backend watcher (picked).** Logic
   stays testable and pure, as AGENTS.md rule 4 requires. The watcher runs it once per feed
   update, not once per request, and remembers what it saw before. That memory is what makes
   the marks steady, and it lets the app spot a train whose delay keeps growing.
2. **Compute on each phone.** Rejected: every phone repeats the work, phones that just opened
   the app have no memory of the last few minutes, and two riders could see different marks.
3. **Logic in the backend.** Rejected: breaks AGENTS.md rule 4 and can't be reused offline.

**Using BART's alert text:**

1. **Labels only (picked).** Simple phrase matching attaches an alert to a mark the data already
   found. A bad match can at worst link the wrong notice, never draw a false mark.
2. **Draw from the text.** Rejected: free text is too unreliable to draw from.
3. **An AI model reads the text.** Rejected: costs money, adds an outside service, and its
   answers can change from run to run.

### 4.2 The data

`bart-math` exports this shape. The backend sends it as is.

```ts
interface Disruption {
  /** Stable while the disruption lasts: kind, line, direction, first and last station. */
  id: string;
  kind: "no-service" | "delayed";
  cause: "schedule" | "canceled" | "late-trains" | "held-train";
  lineId: string;
  /** null when both directions are affected. */
  directionId: 0 | 1 | null;
  /** In travel order (for both directions, in direction 0's order). At least 2. */
  stationIds: StationId[];
  /** "delayed": the median delay of the late trains in the stretch. */
  delaySec?: number;
  /** "no-service" from the schedule: when trains return today, in service-day seconds. */
  untilSec?: number;
  /** A bus line serves these stations today. */
  busBridge?: boolean;
  /** Matched alerts (§4.6). May be empty. */
  alertIds: string[];
  /** When it was first seen. Carried over from `previous` while the id is unchanged. */
  sinceMs: number;
}

function deriveDisruptions(
  staticData: BartStaticData,
  overlay: RealtimeOverlay,
  params: {
    now: Date;
    /** The trains the watcher derived for this update (`deriveTrainPositions`). */
    trains: readonly TrainPosition[];
    /** False when the trip-updates feed is stale. Live rules then don't run. */
    liveFresh: boolean;
    alerts?: readonly { id: string; header: string; description: string }[];
    /** The last result, for steadiness (§4.3) and `sinceMs`. */
    previous?: readonly Disruption[];
    /** Recent samples per trip, oldest first, for held trains. */
    delayHistory?: ReadonlyMap<string, readonly TrainDelaySample[]>;
  },
): Disruption[];

interface TrainDelaySample {
  atMs: number;
  delaySec: number;
  previousStationId: StationId;
  nextStationId: StationId;
}
```

**Station order.** The rules need each line's stations in order. For each line and direction,
use the stop order of the longest trip pattern in the timetable. The web app already does this
for its line pages (`getOrderedStationsForLine`). Move that logic into `bart-math` and have the
web reuse it.

### 4.3 The rules

**Closures from the schedule.** For the service day of `now`:

- **Holiday check first.** If the calendar _adds_ a regular weekly service to this date, it's a
  holiday running another day's timetable, such as Sunday service on Christmas. That's not a
  disruption, so this rule makes no marks that day. In the current dataset this check cleanly
  separates the 4 holidays (Sep 7, Nov 26, Dec 25, Jan 1) from the 15 special-service days.
  None of the special-service days adds a service. On those days, BART lists the normal service
  as removed, and a replacement service with a narrow date range runs instead.
- **Whole line off.** A rail line has trips in the services removed today and none in the
  services running today. Mark the whole line, both directions, from 30 minutes before the
  removed service's first trip until its last trip ends.
- **Part of a line off.** Take the line-to-line hops between stations that the removed services
  run in the window [now − 30 min, now + 60 min] and that the running services don't. Join
  touching hops into stretches per line and direction. When both directions close over the same
  stations, merge them into one with `directionId: null`.
- **`untilSec`** is the first time today a running service crosses the stretch again. It's
  absent if none does.
- **`busBridge`** is true when a bus line's trips today stop at 2 or more of the stretch's
  stations.

This finds the Fremont weekend closures (Aug 29–30, Sep 12–13, Sep 26–27), the Nov 14–15
closure south of 24th St, and Red and Green off all day this Sunday, Dec 6. It finds nothing on
regular days. On three Saturdays (Aug 22, Sep 5, Sep 19) it also marks a few stretches around
6 am, where the replacement timetable starts later than usual. With `untilSec`, those read
"until …", which is accurate.

**Closures from the live feed.** On a line and direction, a hop is closed when 2 or more trips
were due to cross it in [now − 30 min, now + 30 min] and every one of them is canceled or skips
an end of the hop. The parser already reads canceled trips and skipped stops. Whether BART sends
them is unknown. If it never does, this rule stays quiet.

**Delayed stretch.** Per line and direction, order the live-tracked trains (`realtime: true`)
along the line. Find runs of trains next to each other, with no on-time train between them,
where each is late:

- **To start a mark,** each train must be 5+ minutes (300 s) late, with at least 2 trains.
- **To keep a mark** already in `previous`, 3+ minutes (180 s) is enough. This applies to
  trains on the same line and direction that sit inside that earlier stretch, or one station
  beyond either end.

The stretch runs from the rearmost late train's previous station to the frontmost one's next
station. `delaySec` is the median delay of those trains. When both directions of a line have
delayed stretches that share stations, they merge into one with `directionId: null`, covering
both, with the median taken over all their trains.

**Held train.** Using `delayHistory`, a train is held when its delay grew by 3+ minutes over the
last 5 minutes while it stayed between the same two stations. It marks those two stations even
on its own, since one stuck train often means the line is blocked. If it sits inside a delayed
stretch, it adds to that stretch (`cause: "held-train"`) instead of making a second mark.

**Overlaps.** There's one disruption per line, direction, and stretch. A closure wins over a
delay on the same stations.

### 4.4 The watcher (backend)

`apps/backend/src/disruptions/watcher.ts` subscribes to the snapshot store. It holds no
transit logic, only memory and timing:

- **Runs once per trip-updates update** (every 10 s), not per request. It derives positions
  once, appends each live-tracked train's sample to `delayHistory`, calls
  `deriveDisruptions`, and keeps the result.
- **History is trimmed** to the last 10 minutes. Trips gone for 10 minutes are dropped.
- **No flicker.** A live disruption that's missing from one result is kept until it's missing
  from 2 updates in a row.
- **Feed gaps.** While the trip-updates feed is stale (over 30 s old, the existing
  threshold), the watcher keeps showing its last live disruptions for up to 2 minutes, then
  drops them. Schedule closures don't depend on the feed, so they stay.
- **Errors.** If `deriveDisruptions` throws, the watcher logs it once and keeps the last good
  result. `/v1/trains` never fails because of disruptions.
- **After a restart,** schedule closures come back on the first run and live ones after one or
  two updates. `sinceMs` starts over. Nothing is stored on disk (AGENTS.md rule 3).

The watcher is what the maintainer asked for to handle long delays. It's how one delay that lasts
40 minutes reads as one steady mark with a start time, and how a train whose delay keeps growing
is caught.

### 4.5 Fault tolerance

Everything that keeps a bad input from drawing a bad mark, in one place:

| Bad input                                          | What happens                                                             |
| -------------------------------------------------- | ------------------------------------------------------------------------ |
| Stale or missing trip updates                      | Live rules don't run. The last live marks stay up to 2 min, then clear.  |
| One train with a strange delay                     | Needs 2 late trains in a row, or a held train for 5 minutes.             |
| Delay over 3 hours or earlier than −10 min         | Treated as feed noise: ignored by the rules, and no badge on that train. |
| Lines with no live data (the OAK connector), buses | Left out of the live rules. Trains on them get no badge.                 |
| Stops the feed couldn't match to our data          | Already `realtime: false` per train, so left out.                        |
| Holiday timetables                                 | The holiday check (§4.3).                                                |
| A delay hovering near the threshold                | Start at 5 min, keep at 3 min, and the 2-update rule before clearing.    |
| Alert text that doesn't match                      | The mark still shows, and the chip links to Alerts in general.           |
| The disruption math throws                         | The last good result is kept, and trains are served as usual.            |
| An unknown station or line id reaches the web app  | That disruption is skipped. The rest still draw.                         |
| An older backend with no `disruptions` field       | The web app treats it as an empty list.                                  |

### 4.6 Matching alerts (labels only)

The input is each alert's `id`, `header` and `description`, compared case-insensitively.
Every name comes from `bart-data`:

- **Line names:** each line's color name ("Yellow"), and its terminal names taken from route
  long names ("Antioch", "Richmond", "Dublin/Pleasanton"), so "the Antioch line" matches Yellow.
- **Directions:** "in the SFO direction" and "toward Antioch" match the direction whose
  terminal has that name.
- **Kind words:** delay words ("delay", "minute delay", "held", "single tracking") fit
  `delayed`. Closure words ("no service", "closed", "shut down", "bus bridge") fit `no-service`.
  "Systemwide" fits every line.

An alert attaches to a disruption only when it names that disruption's line (or says
systemwide) **and** its kind words fit. If the alert also names stations, it goes only to the
disruption whose stretch includes them. Elevator alerts never attach to stretches.

### 4.7 API

`GET /v1/trains` adds `disruptions: Disruption[]` to its response. With `?lineId=`, only that
line's disruptions are sent. Nothing else changes. No socket event is added, because the map
already polls this endpoint every 10 s.

### 4.8 Drawing it (web)

- `fetchTrains` / `useLiveTrains` pass `disruptions` through, using `[]` when it's missing.
- `MapOverlayState` gains the disruptions plus the elevator-alert station ids. Those come from
  the alerts the app already fetches.
- **Stretch geometry.** A new helper slices `MAP_LINES` between two stations' points for one
  line. Every line is drawn as several features, split where shared track begins and ends, and a
  stretch can cross more than one of them. Slices keep each feature's `offset`, so they draw
  with the same `line-offset` as the base line and sit exactly on it.
- **New layers,** in `buildMapStyle`, all on one new `bart-disruptions` source plus the existing
  train and station sources:
  - glow: under the line casing, wide and blurred
  - ghost: above `bart-lines`, a background-colored mask plus the dashed line
  - chips: a symbol at each stretch's middle, using a stretchable chip image drawn on demand
    (like the train arrows)
  - minutes badges: on `bart-trains`
  - elevator badges: on `bart-stations`, drawn on demand, offset to the circle's top-right
- The marks follow Neon's mobile map layout (`T-30`). Chips are map symbols, so they move with
  the map and stay under the bottom sheets.

## 5. Checking it

**Tests**

- **`bart-math` (synthetic fixtures):**
  - delay runs, the 5- and 3-minute thresholds, a lone late train (no mark)
  - a held train, and the noise limits
  - `liveFresh: false`
  - live closures from canceled trips
  - a removed service with and without a replacement, `untilSec`, and the holiday check
  - alert matching on sample sentences written for the tests (not copied from BART)
- **`bart-math` (real dataset, invariants only):** no schedule closures on any date without
  calendar exceptions, at 6 am, noon, 6 pm and 11 pm. None on any date that adds a weekly
  service. Every closure's stations are on its line.
- **Backend:**
  - the watcher keeps its last result when the math throws
  - the 2-update rule and the 2-minute staleness limit
  - `/v1/trains` carries `disruptions` and still serves trains when the watcher fails
- **Web:**
  - a slice between two neighboring stations ends within 30 m of each station
  - a whole-line slice is as long as the line, within 1%
  - the style has the new layers, and badges filter to late live-tracked trains

**On the real map** (tracked in [`REAL-WORLD.md`](REAL-WORLD.md))

- **Sunday, Dec 6:** Red and Green should be ghosted all day with "No Red trains today" and
  "No Green trains today". This only works if it lands before Sunday.
- **The next weekday rush with a delay alert:** the glow, chip, minutes badges, and matched
  alert should all agree. This needs no BART calls from the dev machine: it reads the deployed
  backend.

**Landing:** the change touches the backend and `bart-math`, so the push restarts Northflank
and ends live syncs. Land it outside rush hour.

## 6. Claude's calls

The maintainer picked the look (§3): fade-and-glow stretches with a chip, the minutes badge,
and the elevator corner badge with its "no" line. The maintainer also picked the build approach
(§4.1) and asked for the watcher. These are Claude's calls; change them here if they read wrong:

- the numbers: 5 min to start a delay mark, 3 min to keep it, 2 trains, held = 3 more minutes
  in 5 minutes, the 3-minute badge, the 2-minute feed-gap limit, and the schedule window
  [−30 min, +60 min]
- "until 7:12 am" on closures where trains come back later that day
- where taps go (Alerts for stretches, the station page for elevators)
- chips and minutes badges hide when crowded; trains and elevator badges never do
- this file's place (`docs/DISRUPTIONS.md`, like `OFFLINE.md`) instead of a dated spec folder

**Left to the builder:** chip drawing details, exact glow width and blur, how far badges sit
from the arrow, and whether the schedule-closure part is cached per few minutes. It changes
only at timetable boundaries.

**Later:** offline mode (`OFFLINE.md`) could run the schedule-closure rule on the phone, since
it needs only the timetable. A "no trains seen where the schedule expects several" rule could
catch unannounced shutdowns. It's left out for now because of the false-alarm risk; revisit
with logged data.

## 7. Build status (handoff from Claude to Neon, 2026-12-03)

Delete this section once `T-29` lands, after moving anything still true into §4.

**Where the work is:** branch `claude`, local only, not pushed (it waits for the maintainer's
review). Every worktree shares one git repository, so from `Tidebound-neon/` run
`git log --oneline origin/main..claude` to see the commits, then rebase onto `claude` or
cherry-pick them. Commits, oldest first: the spec, `docs/REAL-WORLD.md`, `bart-math`, the
backend, and the web helpers.

**Done and tested:**

- `bart-math`: `deriveDisruptions`, `matchDisruptionAlerts`, `getLineStationOrder`,
  `isPlausibleDelay`, and `DISRUPTION_THRESHOLDS` (`src/disruptions.ts`,
  `src/disruption-alerts.ts`, `src/line-order.ts`; 24 tests). README updated.
- Backend: `DisruptionWatcher` (`src/disruptions/watcher.ts`, 5 tests) runs on each new
  trip-updates feed, and every 60 s while the feed is stale. `GET /v1/trains` returns
  `disruptions` (filtered by `?lineId=`) and still serves trains if the watcher throws (2 tests).
  README updated.
- Web: `apps/web/src/lib/map-disruptions.ts` (14 tests in `map-disruptions.test.ts`):
  - `sliceLineBetween(lineId, from, to)` cuts `MAP_LINES` pieces between two stations. It maps
    stations onto Neon's stitched tracks (`track-snap.ts`), and keeps each feature's direction
    and `offset`.
  - `splitLinesForClosures(disruptions)` returns `MAP_LINES` with closed stretches cut into
    pieces marked `closedBy: <disruption id>`. It returns `MAP_LINES` itself when nothing is
    closed.
  - `buildDisruptionsGeoJson(disruptions)` makes glow LineStrings (delays only) plus one chip
    Point per disruption, with properties `{ disruptionId, kind, id: lineId, offset, label }`.
  - `disruptionLabel(d)` writes the §3 chip text.
  - `trainDelayText(train)` returns `"+N"` for live trains 3+ min late, else null.

**Failing on purpose:** `apps/web/src/lib/map-style.test.ts` has 6 new tests, written first,
that spell out the `map-style.ts` work below. `pnpm check` is red until they pass.

**Left to build:**

1. `map-style.ts`:
   - `MapOverlayState` gains optional `disruptions` and `elevatorStationIds` (default `[]`).
   - `buildTrainsGeoJson` adds a `delay` property from `trainDelayText`, only when it isn't null.
   - Sources: `bart-lines` becomes `splitLinesForClosures(disruptions)`. Add a new
     `bart-disruptions` source from `buildDisruptionsGeoJson(disruptions)`.
   - Layers, bottom to top:
     - `bart-disruption-glow`: line, `bart-disruptions`, LineStrings only, `signalAttention`,
       about 10–14 px wide with a 5–7 blur, opacity about 0.6, the same `line-offset` as the
       lines.
     - `bart-lines` and its casing: add `filter: ["!", ["has", "closedBy"]]`.
     - `bart-disruption-ghost`: line, `bart-lines`, filter `["has", "closedBy"]`, line color,
       dashed (`line-dasharray`, butt caps), opacity 0.35.
     - stations, then the selected ring.
     - `bart-elevator-badges`: symbol, `bart-stations`, filter `in` `elevatorStationIds`,
       image `elevator:<surface2>:<text1>`, offset about `[6, -6]`, allow-overlap and
       ignore-placement both true.
     - `bart-train-delays`: symbol, `bart-trains`, filter `["has", "delay"]`, pill image
       `chip:<surface2>:<signalAttention>`, `icon-text-fit: both`, `signalAttention` text,
       variable anchor left or right.
     - `bart-disruption-chips`: symbol, `bart-disruptions`, Points only, plus
       `["in", ["get", "id"], ["literal", activeLineIds]]` when a line filter is on. Image
       `chip:<surface2>:<borderStrong>` with `icon-text-fit`, `text1` text, variable anchor.
     - labels, trains, then trains-top. The trains must stay last (an existing test checks).
   - Placement runs top-down, so labels win over chips, and chips over badges (§3, crowding).
   - Glow and ghost opacity fade on filtered-out lines, like `lineOpacity`.
   - `resolveMapTap` gains `chipDisruptionId?` and `stretchDisruptionId?`, with result
     `{ kind: "disruption", disruptionId }`. Priority: direct train, label, chip, train reach,
     circle, stretch, empty (tested).
2. `MapCanvas.tsx`:
   - In `setMissingStyleImageResolver`, draw `chip:` ids as a rounded pill at
     `devicePixelRatio`. Use `addImage` with `stretchX`, `stretchY` and `content` so
     `icon-text-fit` stretches it. Draw `elevator:` ids as the §3 badge: a 14 px circle, a
     1 px ring, up/down arrows, and a "no" line.
   - Tap tests: query `bart-disruption-chips` (about 4 px), then `bart-disruption-glow` and
     `bart-disruption-ghost` (about 6 px). Read `disruptionId` from the chip and glow features,
     and `closedBy` from the ghost.
   - Check `bart-elevator-badges` as a station circle hit, so it selects the station.
   - Add an `onDisruptionClick(id)` prop, and show the pointer cursor over chips.
   - Rebuild the style when the disruptions change. Key the effect on
     `JSON.stringify(disruptions)` so the 10 s poll doesn't call `setStyle` for nothing.
3. `api.ts`: `fetchTrains` returns `disruptions: res.disruptions ?? []`. `live-data.tsx`:
   `useLiveTrains` returns `{ trains, disruptions, loading }`, with `[]` for sample data.
4. `MapView.tsx`:
   - Pass the disruptions in, plus `elevatorStationIds` from `useLiveData().alerts` (those
     with `source === "elevator"`, using their `affectedStationIds`).
   - A disruption tap selects it like a station. The panel shows a card with the chip label,
     "Since <time>" (`formatEpochClockTime(sinceMs)`), the matched alerts (`alertIds`) as
     `AlertCard`s, and a link to `/alerts`. Add a key entry and CSS to match.
5. Check it by eye on the dev server, in dark and light, on desktop and phone width. The dev
   backend sends `[]` until there's a disruption. To see marks, pass a fake disruption list in
   while developing, and don't commit it.
6. Docs:
   - this file: status, and §3 "Tapping" now opens the map panel card instead of Alerts;
   - `DESIGN.md` §11.5;
   - `PLAN.md` §1 and §12, and `plan.html` to match;
   - `AGENTS.md` status and `TASKS.md`;
   - `REAL-WORLD.md`: add that `T-28` emails the maintainer 7 days before the schedule data
     runs out.
7. `pnpm check` green (restore `apps/web/src/generated` if the build rewrites it). Leave the dev
   server up for review.

**Calls Claude made (change them if they read wrong):**

- Closures merge both directions only when the station sets match exactly. Delays merge when
  they share 2+ stations.
- Ids carry over from the previous update by overlap, so a delay keeps its start time while it
  moves along the line.
- Alert matching treats terminal names (and codes like SFO) as line names. It needs 2+ stations
  when no line is named.
- The watcher reruns every 60 s while the feed is stale, so schedule closures don't freeze.
- The router takes a `disruptions()` function, not the watcher class.
- The web keeps its own `getOrderedStationsForLine`. It builds no `BartStaticData`, so using
  `bart-math`'s version would pull the whole schedule into the client.
- Closed stretches are cut out of the base line, not masked. A background-colored mask would
  show as a stripe over land and water.
- Chips name stations by their map label (the part before "/"). So it's "24th Street", not the
  spec's "24th St", and SFO reads as "San Francisco International Airport".
- Canceled-trip closures say "No trains A–B" with no "today" or "until".
- "Held near X" is used only for a two-station stretch, with X the station the train left. A
  held train inside a longer late run reads as that run's delay.
- The slice test allows for stations drawn off their line: SFIA's dot is about 42 m from the Red
  line.

**Landing:** the backend and `bart-math` commits restart Northflank. Land outside rush hour,
and before Sunday, Dec 6, so the Red and Green closure that day shows (§5).
