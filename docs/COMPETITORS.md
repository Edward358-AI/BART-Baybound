# Competitive Landscape, Benchmarks & Idea Backlog

**Status:** research & benchmark reference compiled 2026-12-03 from live Chrome inspections (`whereisbart.com`, `trains.fyi/networks/bart/`, `bart.gov/schedules/eta`, `subwaynow.app`, `lite.subwaynow.app`, `traintracker.transitmatters.org`) and ecosystem research. Nothing here is a committed spec until moved into [`PLAN.md`](PLAN.md) and [`TASKS.md`](../TASKS.md).

---

## 1. Executive Summary

1. **Train Sync is genuine whitespace.** Across every transit app, navigation app, and meetup tool surveyed, nothing matches two riders from different origin stations onto the same live `trip_id` (or synchronized transfer hub) with automatic delay re-planning. Incumbents either broadcast a single rider's phone GPS (which dies in the Transbay Tube) or pick a static midpoint café.
2. **BART's missing `VehiclePositions` feed creates a real moat.** Because BART publishes GTFS-RT `TripUpdates`, `ServiceAlerts`, and its legacy ETD API — but **no live GPS `VehiclePositions` feed** — even fleet-tracking specialists like **Pantograph** skip BART completely, **trains.fyi** falls back to schedule-simulated `ghost_*` trains (`Active Trains: 0`), and **Google/Apple Maps** show no live train map at all. Tidebound's pure [`bart-math`](../packages/bart-math/README.md) fusion of GTFS-RT `TripUpdates`, legacy ETD, and static GTFS shapes is rare in the Bay Area.
3. **Ecosystem fragmentation & Android abandonment.** BART riders currently juggle 3–4 separate tools (Official App for parking/planning, `Catchable`/`Live BART`/`BARTist` for quick departures, `@alerts.bart.gov` / `r/bart` for real delay ground truth, `whereisbart.com` / `bart-map.org` for live trains). Android lost its longtime minimalist favorite (_BART Runner_), **Transit App** paywalls most BART riders behind Royale (BART is not a sponsor), **Moovit** buries schedules under pop-up ads, and **Google/Apple Maps** offer zero offline transit routing in the Transbay Tube.
4. **Only two true first-party BART moats exist:** mobile parking payments / license-plate enforcement (Official BART App) and direct BART Police / biohazard dispatch workflows (BART Watch / Official App). **Even BART's own official app has no real-time per-car occupancy sensors** — every core transit signal (departures, car lengths, platforms, fares, service advisories, elevator outages) is publicly available.

---

## 2. Live Chrome-Inspected Benchmarks

Observed directly in Chrome on 2026-12-03:

| App / Site                                                                                                         | Framework & Map Stack                                                                           | Tiles / Basemap                                                                          | Live Data & Cadence                                                                                                   | Shared Tracks & Motion                                                                                                   | Train Click / Station Click                                                                                                                                                                                              | Observed Flaws & Gaps                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`whereisbart.com`** (MIT OSS: `brendannee/whereisbart.com`)                                                      | Static HTML + jQuery `3.3.1` + Leaflet `1.3.4` (`0` SVG/Canvas layers)                          | `©2012 Google` raster transit tiles (`mt1.google.com/vt/lyrs=m@121,transit\|vm:1`)       | Browser directly polls `api.bart.gov/api/etd.aspx?cmd=etd&orig=ALL` every **~5s** via JSONP/XML; no own backend or WS | HTML `divIcon` pills (`A`, `B`, `DC`, `P!`) with perpendicular CSS offsets; **discrete jumps** (no interpolation)        | Train: popup (`Next Station`, `Delayed: 2:13 mins`) + drops downstream ETA badges along route. Station: per-platform ETD list                                                                                            | Misses **Grey/OAK** (`0` trains); inconsistent Yellow headsigns (`P`/`M`/`A`/`SFO`); stale ETA badges stay after closing popup; broken mobile (`250px` sidebar leaves `125px` map width)                                |
| **`trains.fyi/networks/bart/`** (Closed core; Web/iOS/Android/Apple TV)                                            | Next.js + MapLibre GL JS (Leaflet + OSM on static route sub-pages)                              | **OpenFreeMap** vector tiles + custom GCS vector tiles (`2D`/`3D` buildings & `🛤️` rail) | Own backend (`api.trains.fyi/api/v5/bart/positions/` & `/routes/all/`), **~20–30s** polling, no WS                    | WebGL colored circles + directional arrows; **smooth gliding** between polls; shared tracks **stacked**                  | Train: summary card below map + `/trains/<id>/` Stop Timeline. Station: **not clickable** on main map (`0` station markers)                                                                                              | Renders schedule-inferred **`ghost_*` trains** (`Active Trains: 0` in stats, `Speed: N/A`); keeps raw `"SFO / SF / Antioch"` corridor headsigns; `952px` mobile horizontal overflow; `#google_vignette` full-screen ads |
| **`bart.gov/schedules/eta`** (Official BART web board)                                                             | Drupal HTML/CSS (`0` `<canvas>`, `0` `<svg>` maps)                                              | None (station `<select>` only)                                                           | Polls `/schedules/eta_schedule/<STN>` + `/schedules/advisories/heading` every **15s**                                 | No map                                                                                                                   | Station list by Platform or Name; car counts (`6/9/10 car`), system train count, cancelled/added legend; destination links to static station page                                                                        | No live map, no trip click-through, advisory box pushes departures below the fold on narrow screens, GTM/DoubleClick/social tracking pixels                                                                             |
| **`subwaynow.app`** (`theweekendest.com`) & **`lite.subwaynow.app`** (`goodservice.io`) (NYC MTA; OSS by Sunny Ng) | React + Mapbox GL JS (`subwaynow.app`); HTML/CSS grid + schematic modals (`lite.subwaynow.app`) | Custom dark Mapbox style (Streets v8 + Terrain v2 + OSM)                                 | Rails + Postgres + Redis backend (`api.subwaynow.app/stops/`, `/routes/?detailed=1`) with top countdown progress bar  | Side-by-side **offset shared-corridor ribbons**, circular directional bullets, tap-a-line isolation dimming other trunks | Line: `Good Service` / `Not Good` / `Service Change` / `Delay`, `MAX HEADWAY`, `TRIP RUNTIMES`, per-segment `(+4 min)` deltas. Train: `Trip ID`, `Train assigned to trip 16 min behind schedule`, upcoming-stop timeline | NYC MTA-specific, no trip planner or multi-rider sync; zero ads and very clean mobile top-bar collapse (`~85%` map visible)                                                                                             |
| **`traintracker.transitmatters.org`** (`v2.7.0`, Boston MBTA; OSS by TransitMatters)                               | React/TS custom **pure SVG** schematic (custom turtle-graphics DSL; `0` `<canvas>`, `0` tiles)  | None (full-bleed active line color background)                                           | Python backend (`traintracker-api.labs.transitmatters.org/stops/`, `/routes/`, `/trains/`, `/predictions/`)           | Smooth white SVG Bezier branches + directional arrows; filters (`OLD`, `NEW`, `ALL`, `PRIDE`, `❄️`)                      | Train popup: station proximity, lead car `#`, next departure to the second, speed (`21.7 mph`), car consist + **per-car crowding bars** on Orange Line; fleet stats drawer                                               | Schematic only (no street context, planner, fares, or alerts on tracker); mobile top-terminus popups can overlap header filter pills                                                                                    |

---

## 3. BART-Specific Ecosystem

### 3.1 Official BART Channels

- **Official BART App** (iOS / Android, `bart.gov/schedules/app`, ~4.6★): Ad-free, pinned stations, multimodal planner (BART + regional agencies/Uber), beta **"BART Assistant"** AI chatbot, elevator/escalator notices, in-app **Report a Biohazard**, and exclusive **Contactless Parking Payments** (Daily/Reserved/EV, up to 5 license plates, pay by card/PayPal/Venmo).
  - _Gaps:_ Split from _BART Watch_; parking gateway/plate bugs trigger most 1★ reviews (`$75` citations); slow/freezing on weak underground signal; no live moving-train map; **no live per-car passenger occupancy** (only historical ridership charts exist on `bart.gov`).
- **BART Watch** (iOS / Android, built by ELERTS Corp., `bart.gov/about/police/bartwatch`): Direct discreet text/photo reporting to BART Police dispatch with **offline tunnel queuing** (auto-sends on reconnect).
  - _Gaps:_ Separate app from Official BART; subject of an earlier privacy lawsuit over IMEI/location collection outside active reports; complaints about slow dispatch response on moving trains.
- **Official Alert Feeds:** Bluesky `@alerts.bart.gov` (public, no login, automated ≥10-min multi-train delays), X `@SFBARTalert` / `@SFBART`, BART SMS/email subscriptions, and official **IFTTT** applets (bridging advisories into Slack/Discord/Mastodon). No official native Slack or Discord bots exist.
- **BART Open Data (`bart.gov/about/developers`):** Free static GTFS (with platform codes), GTFS-RT (`tripupdate`, `alerts.aspx` — **no `VehiclePositions`**, plus 600-series eBART/Antioch `trip_id` mismatches), and the 2010-era Legacy XML/JSON API (`api.bart.gov`: `etd.aspx`, `bsa.aspx`, schedules, car `length`, `delay` seconds).

### 3.2 Third-Party BART Apps & Web Trackers

- **Live BART** (`livebart.com`, iOS/Android, **$1.99**): Instant GPS lock to nearest station, legacy ETD departures with car lengths & platforms, plus a **"Get a seat"** congestion estimate. Paid download; no live animated map, disruption overlays, or offline mode.
- **BARTist** (`bartist.app` / `github.com/unix1/bartist`, iOS Swift, **OSS**): 100% free, zero ads, zero analytics/accounts, fast native ETD departures with car lengths and zoomable static day/night maps. iOS-only; no planner, fares, live train map, or offline mode.
- **Catchable: BART & Muni Times** (iOS / Apple Watch / CarPlay, indie `r/bart` favorite): Solves _"Can I catch this train?"_ using local walk/bike/drive pace to drive **iOS Live Activities** with human cues (_Relax, Keep going, Hurry, Let go, Made it_) and iOS Shortcuts auto-start. iOS-only; narrow commute-pacing scope.
- **Catch** (`catchnext.app`, iOS / watchOS): Shows next 3 home↔work departures, auto-flips Inbound/Outbound by location or time of day, and offers rich Apple Watch complications. iOS/Watch-only; fixed commutes only.
- **Easy BART** (iOS, Palm Bits LLC): Mature departures + schedules + fare calculator + advisories with freemium/IAP friction and dated UI; no live train map.
- **Widget for BART** (Android, Rohan Juneja) & **BART Better** (`triliner.com`, Android): Lightweight Android home-screen departure widgets/utilities with line filtering and no third-party data sharing, helping fill the gap left by retired Android classics.
- **Third-Party Web Trackers:**
  - `bart-map.org`: Interactive map combining clickable stations, ETDs, elevator status, and alerts; lacks RAPTOR trip planning, fares, offline mode, and Train Sync.
  - `headways.transbay.dev`: Community live map estimating BART positions/speeds from non-GPS feeds.
  - `Narlotl/bart-live` (OSS): Fuses GTFS-RT `TripUpdates` + GTFS `shapes.txt` to interpolate train positions and average speeds.
  - `transitstat.us` (`github.com/transitstatus/transitstatus-react`, OSS React PWA): Fast, ad-free multi-city enthusiast tracker showing live BART lines, run numbers, and arrival boards; generic multi-agency UI with no planner, fares, or offline mode.
  - `transsee.ca` (Freemium): Power-user schedule-adherence tracker with historical analytics, bus-bridge info, and explicit `?` cues for unconfirmed predictions; dense 2000s UI with ads on the free tier.
- **Retired Classics:** **BART Runner** (Android OSS, `dougkeen/BartRunnerAndroid` — removed after decade-old Android/API breakage), **Routesy** (iOS — broke on backend migrations), **Embark SF BART** (acquired by Apple in 2013 for Apple Maps transit).

### 3.3 Ambient Hardware, Kiosks & Developer Utilities

- **Commercial Ambient Wall Maps:** **TrainTrackr** (`traintrackr.io`, PCB RGB LED BART map) and **Metroboard** (`designrules.co`, walnut + aluminum BART + Caltrain live LED wall display).
- **Desk Signs & E-Ink:** **Tidbyt / Tronbyt** (64×32 RGB pixel departure signs; community self-hosted via `tronbyt.com`), **TRMNL E-Ink** (`oaklandgit/bart-departure` HTML/CSS e-paper departure plugin), and DIY ESP32 / MatrixPortal S3 / Raspberry Pi LED replicas (`benarnav/arrivals-board`).
- **Kiosks & Dev Tools:** `BlinkTagInc/realtime-bart-display` (office lobby kiosk) & `node-gtfs-realtime`, `trentwiles/BARTAPI`, `oakbrad/bart-mqtt.py` & Home Assistant sensors, **Raycast BART** extension, **BART MCP Server** (`pipeworx-io`), and Bret Victor's 2005 **BART Widget** (`worrydream/bartwidget` / _Magic Ink_) — still a benchmark for zero-chrome single-glance timeline design.

---

## 4. Major Multi-Modal & Regional Apps (BART Lens)

- **Transit App:** Best nearby-departures home screen; **GO mode** (crowdsourced GPS + **phone accelerometer/gyroscope dead-reckoning** underground + **iOS Live Activities / Dynamic Island**); Rate-My-Ride.
  - _BART gaps:_ **BART, SFMTA, AC Transit, Caltrain, and SamTrans do not sponsor Transit Royale** ($4.99/mo or $24.99/yr), so most BART riders hit paywalls when checking distant stations or future timetables; misses BART car lengths and map elevator badges; GO crowdsourcing freezes in the Transbay Tube.
- **Citymapper:** Acquired by **Via** (2023); SuperRouter (transit + Uber/micromobility), **Best Train Car** (`⬜⬜⬜▶️` exit/escalator alignment), Get-Off alerts, _Meet Me Somewhere_, Share Live Trip, Live Activities.
  - _BART gaps:_ Ad-supported free tier (Club ~$9.99/yr); spotty best-car data on BART with no live car count; frequent stale routes during BART single-tracking/closures; GPS battery drain; generic global UI.
- **Google Maps & Apple Maps:** Unmatched POI/walking directions, indoor station exits, Google crowdsourced occupancy guesses, Apple Wallet **Express Transit + Clipper** tap-through + Watch haptics.
  - _BART gaps:_ **Neither supports offline transit routing or schedules** in the Transbay Tube; neither shows a live BART train map or train car counts; both lag on BART ghost trains/cancellations and timed transfers; both now surface sponsored search listings (Google also ties deeply to persistent account location tracking).
- **Moovit:** Owned by **Intel / Mobileye**; broad coverage + crowdsourced reports + Get-Off alerts.
  - _BART gaps:_ Aggressive full-screen pop-up ads blocking urgent transfers, core features behind Moovit+, thin Bay Area crowdsourcing, unreliable underground stop alarms, heavy ad-tech tracking footprint.
- **Pantograph (`pantographapp.com`):** Enthusiast-favorite live fleet map (iOS/macOS/Web, no native Android, $15–$30/yr Pro) tracking 20+ Bay Area agencies with vehicle numbers, missed trips, and assignment history.
  - _BART gap:_ **BART is absent from Pantograph's live fleet map** because BART lacks GTFS-RT `VehiclePositions`. No trip planner, fares, or underground offline mode.
- **Clipper 2.0 / BayPass / 511.org / MuniMobile:**
  - **Clipper 2.0** (launched Dec 10, 2025 via Cubic/MTC) adds instant loads, **Tap-and-Ride** contactless credit/debit/Apple Pay at BART gates, and standardized **$2.85** 2-hour inter-agency transfer discounts — but suffered severe rollout glitches (frozen screens, migration failures, rejected passes). Registered accounts tie trip history to billing identity.
  - **MuniMobile** is retiring (never worked on BART); **Clipper BayPass** Phase 2 pilot runs through 2027 (institutional employers/universities only, not retail).
  - **511 SF Bay** (`511.org`) provides regional SIRI/NeTEx/GTFS-RT feeds (60 req/hr default developer cap) via a slow bureaucratic portal.

| Capability                       | Transit App                                | Citymapper                       | Google / Apple Maps                | Moovit                        | Pantograph                       | Clipper / 511         | **Tidebound**                                                         |
| -------------------------------- | ------------------------------------------ | -------------------------------- | ---------------------------------- | ----------------------------- | -------------------------------- | --------------------- | --------------------------------------------------------------------- |
| **Zero Ads & No Core Paywall**   | No (Royale paywall; BART un-sponsored)     | No (Ads / Club)                  | No (Sponsored search listings)     | No (Pop-up ads / Moovit+)     | Yes (Free live map; Pro history) | Yes                   | **100% free, zero ads, no paywall**                                   |
| **Zero Account / No Server PII** | Good (B2B analytics, no broker sales)      | Account/ad telemetry             | Google tracks deeply; Apple better | Heavy Mobileye/ad tracking    | No account needed                | Tied to payment/Cubic | **Zero accounts, zero DB, device-only prefs**                         |
| **Live BART Train Map**          | Partial (crowdsourced GO dies underground) | No                               | No                                 | No                            | **No BART live feed**            | No                    | **GTFS-RT + ETD shape interpolation + shared-track offsets**          |
| **BART Car Lengths & Elevators** | No                                         | No car counts                    | No                                 | No                            | N/A                              | Raw 511 data only     | **Live 3–10 car counts, platforms & map elevator badges**             |
| **Offline / Transbay Tube Mode** | Static schedules only; GO dies underground | Cached active trip only          | **No offline transit routing**     | Unreliable underground alarms | Online only                      | Online only           | **Bundled GTFS + on-device RAPTOR + offline PMTiles (`T-17`–`T-24`)** |
| **Visual Disruption Map**        | Text banners                               | Text banners (often stale)       | Text banners                       | Crowdsourced text             | Missed-trip tables               | Text alerts           | **Closed/delayed stretches + `+min` badges (`T-29`)**                 |
| **Meet on the Same Train**       | No                                         | Static pin ("Meet Me Somewhere") | No                                 | No                            | No                               | No                    | **Train Sync (2 origins → same train + live re-plan)**                |

---

## 5. Global Best-in-Class Rail Tracker Patterns

- **Good Service (`goodservice.io`) & Subway Now (`theweekendest.com` / `subwaynow.app`):**
  - _Max Headway Discrepancy:_ Flags a line irregular when worst-case predicted wait gap in the next hour exceeds schedule by `≥ 3 min`.
  - _ETA-Creep Stalled Train Detection:_ Compares a trip's current predicted arrival against its initial predicted arrival; if it slips `> 5 min`, flags the train as actively stalled/delayed (`since X mins ago`).
  - _Observed vs. Scheduled Runtime & Reroutes:_ Surfaces extra minutes added over a stretch and dynamically redraws routes from live GTFS-RT `stop_time_update` stop sequences.
- **MetroHero (WMATA DC, GPL OSS `jamespizzurro/metrohero-*`):** "Anti-gaslighting" design — shows held/tardy trains (`BRD*`, red accent), compact car-count + destination chips (`8-car`), and **trailing gaps** so riders on a crowded platform see whether an empty train is right behind or a 20-min gap follows.
- **Mini Tokyo 3D (`minitokyo3d.com`, MIT OSS `nagix/mini-tokyo-3d`):** **Ease-in / ease-out dwell physics** along polylines instead of constant-speed linear motion, dedicated **Underground Mode**, and one-tap **Follow Train** camera lock.
- **geOps TRAVIC (`tracker.geops.ch`, OSS `mobility-toolbox-js`):** Honest data-provenance borders (unbordered = schedule-only; green `< 3 min`, amber `3–5 min`, red `> 5 min` late) + click-to-highlight remaining trajectory.
- **London Underground (`intertube.eta.st`, `traintimes.org.uk/map/tube/`):** Same non-GPS constraint as BART; pairs block-state interpolation with honest micro-location status copy (_At Platform_, _Between X and Y_, _Held_). Also (`londonunderground.live`) validated staying inside a single MapLibre/WebGL pipeline rather than fighting Two-Canvas/Three.js camera sync.
- **Amtraker (`amtraker.com`, OSS `piemadd`) & TransSee (`transsee.ca`):** `Amtraker` (MapLibre + Protomaps + Bun) optimizes specifically for low-bandwidth mobile users on moving trains; `TransSee` marks unconfirmed predictions with `?` cues and shows adjacent vehicle gaps.
- **Bay Area Trackers (`caltrain.live`, `caltrain.app`, `munimap.live`):** Single centralized poller + snapshot cache (to stay under 511.org's 60 req/hr limit) + client-side polyline easing.

---

## 6. Social Transit Coordination vs. Train Sync

- **Passive 1-to-N Broadcasting:** Citymapper _Share Live Trip_, Transit GO _Dotwatchers / GO Parties_, Google _Share Trip Progress_, and Apple _Check In_ / _Find My_ broadcast one person's live location/ETA. All rely on the sender's phone GPS/cell signal (stalling in the Transbay Tube) and leave two friends texting manually to coordinate.
- **Static Midpoint / Isochrone Pickers:** `TravelTime`, `Equidistance`, `MeetInTheMiddle`, `Midpoint`, and Japan's `NAVITIME` / `Jorudan` (_machiawase eki_) compute equidistant venues/stations from static schedules — never touching live `trip_id` vehicles.
- **Validated `r/bart` Coordination Pain Points:**
  - Frantic last-second texts (_"just got on, 2nd car from front"_) right before T-Mobile/AT&T signal drops in downtown SF or the Transbay Tube.
  - Directional timed-transfer asymmetry (southbound Yellow↔Orange timed meet at **MacArthur**, northbound at **19th St Oakland**) and BART's ~1-minute hold rule silently severing transfers.
  - Varying 6/8/10-car consists causing friends on the same train to end up at opposite ends of a 700-foot platform.

---

## 7. BART Rider Pain Points (`r/bart` & App Reviews)

1. **Disruptions & Ghost-Train Lag:** Official app, station clocks, and Google/Apple Maps desync during signal/power failures or single-tracking; trains freeze at `"4 min"` or vanish. Riders fall back to `@SFBARTalert`, Citizen, and `r/bart` for ground truth.
2. **Transbay Tube & Tunnel Dead Zones:** Moving trains in the Transbay Tube and Market St/Oakland tunnels drop signal sharply (worst on T-Mobile, intermittent on AT&T/Verizon), freezing online apps.
3. **Underground GPS Stop-Alarm Failures:** GPS geofence apps (Citymapper Get Off, Naplarm, Wake Me There) lose GPS underground and fire late or never; web PWAs also pause JS timers when screen-locked.
4. **Elevator & Escalator Outages:** Chronic outages across BART's 87 elevators (highlighted by the 2024 federal ADA settlement); disabled riders and parents with strollers hate burying outage advisories in text walls instead of inside trip legs.
5. **Peak 6-Car Crowding & Bike Rules:** Unpredictable shorter trains cause Tube crowding; "No bikes in Car 1" and best-car-for-exit alignment are constant commuter pain points.
6. **Single-Tracking Platform Swaps & Timed-Transfer Anxiety:** Late-night/weekend single-tracking flips platforms abruptly; tight 1–2 min cross-platform transfers and last-train cutoffs (~12:00–12:30 AM) cause high anxiety.

---

## 8. Candidate Idea Backlog for Tidebound (Zero-DB, Zero-PII)

All candidates below preserve [`AGENTS.md`](../AGENTS.md) rules 3 & 4 (no personal data on the server, no accounts, no DB; pure transit math in `bart-math`).

### 8.1 Web & Backend (`bart-math` / `apps/backend` / `apps/web`)

| Priority | Idea                                                                                   | Source Benchmark                        | How It Fits Tidebound                                                                                                                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0**   | **ETA-Creep "Held / Slipping" Train Detection**                                        | `goodservice.io`, `MetroHero`           | Track each trip's predicted arrival across recent 10s backend snapshots in memory; if ETA slips `≥ 3–5 min` without advancing, flag train as **Held (`+6 min`)** on map & in `DisruptionWatcher` before BART posts a text alert.                      |
| **P0**   | **Upcoming-Stops Timeline in Map Train Card**                                          | `subwaynow.app`, `whereisbart.com`      | Backend already computes & serves `upcomingStops` on `GET /v1/trains/:tripId` and `train:position`. Render a compact remaining-stops list (ETA + platform + transfer cues) inside the map train card.                                                 |
| **P1**   | **In-Sync Car Selector (`Car 2 of 8` / `Front · Middle · Back`) + Tunnel Reassurance** | `Citymapper`, `r/bart`                  | Surface live train `length` (6/8/10 cars) inside Train Sync and let either rider tap their car section (directional nose indicator), plus show _"Tracking your friend's train live via BART — updates even underground"_ when a partner goes offline. |
| **P1**   | **Trailing-Gap & Tight-Transfer / Last-Train Warnings**                                | `goodservice.io`, `MetroHero`, `r/bart` | In Departures & Plan: show trailing gap when large (`Following: 18 min gap`), flag tight transfers (`2 min margin at MacArthur — tight`), and badge **"Last train of the night"**.                                                                    |
| **P1**   | **Single-Tracking Platform-Override Callout**                                          | `r/bart`                                | When live ETD `platformCode` differs from the trip's static GTFS platform, highlight `Platform 2 (changed)` clearly on Departures and Train cards.                                                                                                    |
| **P1**   | **Elevator Outages Scoped onto Planned Trips**                                         | `r/bart`, `T-29` follow-up              | Annotate `ItineraryCard` warnings when origin, transfer, or destination station has an active elevator outage (and optionally offer an "avoid elevator outages" toggle in Trip Planner).                                                              |
| **P2**   | **Subtle Delay Halo Ring & Tap-to-Isolate Line**                                       | `TRAVIC`, `subwaynow.app`               | Keep BART line colors sacred for arrow fill; add a subtle outer ring on delayed trains (`3–5m` amber, `>5m` red) and dim unrelated lines when a single line/train is selected on shared trunks.                                                       |
| **P2**   | **Ease-In / Ease-Out Dwell Motion Curve**                                              | `Mini Tokyo 3D`, `intertube`            | Replace constant-velocity linear tweening with subtle acceleration/deceleration + station dwell pause (`At Platform` vs `In Transbay Tube`).                                                                                                          |
| **P2**   | **Best-Car Exit Tips & Bike-Car Note**                                                 | `Citymapper`, `r/bart`                  | Optional static station metadata in `bart-data` noting elevator/escalator car positions and `"No bikes in Car 1"` on bike-relevant views (no backend/PII needed).                                                                                     |
| **P2**   | **Compact Schematic Line Strip View**                                                  | `TransitMatters`, `goodservice.io`      | Optional linear evenly-spaced station strip per line showing train spacing, headway gaps, and slow stretches cleanly without downtown geographic crowding.                                                                                            |
| **P2**   | **Short-TTL Edge Caching on `GET /v1/overlay`**                                        | `trains.fyi`, `Amtraker`                | Once `T-18` adds `GET /v1/overlay`, a `5–10s` CDN cache header lets Tidebound absorb r/bart traffic spikes with minimal Northflank origin load.                                                                                                       |

### 8.2 Phase 3 Mobile App Ideas (Spring 2027)

- **iOS Live Activities & Dynamic Island** (`Transit`, `Catchable`): Pin live departure, transfer, or Train Sync countdowns to the Lock Screen.
- **On-Device Walk-Time Pacing (_"Can I catch this?"_)** (`Catchable`): Local GPS/step pace math showing _Relax / Hurry / Missed_ without any location data leaving the phone.
- **Sleep-Safe Underground Stop Alarms** (`Transit`, `r/bart`): Train-anchored alarms backed by foreground service (Android) / Live Activities + push notifications (iOS) + inertial dead-reckoning through the Transbay Tube.
- **Home-Screen & Watch Widgets** (`Widget for BART`, `Catch`, `BART Runner`): Zero-tap starred-station departure widgets filling the abandoned Android _BART Runner_ gap.

### 8.3 Deliberately Out of Scope

- **Parking payments & stall/plate enforcement** — requires user accounts, payments, and license-plate PII.
- **Safety / police / biohazard dispatch** — belongs to BART Police (_BART Watch_ / `510-464-7000`).
- **Clipper card balances / tap management** — closed MTC/Cubic account ecosystem; fare display is the right boundary.
- **Crowdsourced incident chat / social feeds** — requires accounts, moderation, and a database; keep disruption detection deterministic from live feeds.
- **Multi-agency Uber / scooter / regional bus bloat** — Tidebound wins by being the fastest, sharpest, ad-free, offline-capable **BART specialist**.
- **Fake per-car passenger occupancy** — BART publishes no live per-car weight/occupancy API; use honest live train `length` (car count) instead.
