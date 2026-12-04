# Settings, Centralized Notifications, Dashboard Upcoming Strip & Compact Mobile Banners

Specification for replacing scattered background-alert prompts with a single `/settings` page, adding Base64 data portability, surfacing active alarms and sync milestones at the top of `/`, and shrinking mobile line-status and advisory banners so live departures stay above the fold.

---

## 1. Goals & Scope

1. **Centralize notification controls** in `/settings#notifications` and remove standalone `"Enable background alerts"` / `"Background notifications"` controls from `/sync/[code]` and `/alerts`.
2. **Keep the navbar clean around `768px`** using a Settings gear icon below `1024px` and a `"Settings"` nav link at `>= 1024px`.
3. **Support 3 per-category notification toggles** under a single master `Background alerts` toggle (`Stop alarms`, `Train Sync — Critical & boarding`, and `Train Sync — Room updates`).
4. **Add zero-backend Base64 export/import** for durable `localStorage` preferences without leaking ephemeral credentials or large caches.
5. **Surface upcoming personal events** (all armed Stop Alarms + active Train Sync milestone) at the **top** of the `/` dashboard instead of at the bottom of the mobile stack.
6. **Shrink the mobile status & advisory banners** vertically so departures remain immediately visible above the fold on phones.

---

## 2. Navigation & Entry Points

At `768px`, `Header` currently measures ~720px across BrandLockup + 5 links + FreshnessPill + ThemeToggle; inserting a 6th text link (`Settings`, ~75px) crowds or wraps the bar. Use a 3-tier responsive layout instead:

| Viewport | Left / Primary Nav | Right Controls (left → right) |
| --- | --- | --- |
| **Mobile (`< 768px`)** | `[BrandMark + route title]` (`"Settings"` on `/settings`) | `[FreshnessPill compact]` `[Settings gear]` `[ThemeToggle]` |
| **Compact desktop (`768px – 1023px`)** | `[BrandLockup]` + 5 links (`Sync`, `Plan`, `Departures`, `Map`, `Alerts`) with tightened spacing (`gap: 16px`) | `[FreshnessPill]` `[Settings gear]` `[ThemeToggle]` |
| **Desktop (`>= 1024px`)** | `[BrandLockup]` + 6 links (`Sync`, `Plan`, `Departures`, `Map`, `Alerts`, **`Settings`**) | `[FreshnessPill]` `[ThemeToggle]` |

- **Gear button:** `Settings` icon from `lucide-react` (`size={20}`, `strokeWidth={1.5}`) wrapped in `IconButton` beside `ThemeToggle` in `Header.tsx`, `aria-label="Settings"`, styled with an active state when `pathname === "/settings"`. Hidden at `min-width: 1024px`.
- **Desktop nav link:** `{ href: "/settings", label: "Settings" }` shown only at `min-width: 1024px` next to `Alerts`.
- **BottomNav:** Unchanged at 6 items (`Home`, `Sync`, `Plan`, `Arrivals`, `Map`, `Alerts`) so 360px phones never overflow.
- **Footer:** Add a `Settings` link beside `All stations` in `Footer.tsx`.

---

## 3. Removing Scattered "Enable background alerts" Controls

### 3.1 Removed controls
1. **`SyncRoomView.tsx`:** Remove the `"Enable background alerts"` button, `"Background alerts on"` label, and inline iOS Home Screen prompt from the room action bar.
2. **`AlertsView.tsx`:** Remove the entire `"Background notifications"` card (`"Enable & test"` / `"Send test alert"`). That functionality moves to `/settings#notifications`.

### 3.2 Background registration & inline status copy
- **Silent conditional registration:** When a rider arms a Stop Alarm (`StopAlarmCard`) or opens/joins a Train Sync room (`SyncRoomView`), check `notificationPrefs`:
  - Register background Web Push (`requestPermission: false`) **only** when `notificationPrefs.enabled === true` **and** the matching category is enabled (`stopAlarms` for alarms; `syncCritical || syncUpdates` for Train Sync).
  - Never trigger an unexpected browser `Notification.requestPermission()` dialog outside `/settings`.
- **`StopAlarmCard.tsx` inline caption (no action button):**
  - If a background push registration is active for the alarm: `"Background alert active. Works even with screen locked."`
  - If `pushEnv === "ios-install-required"` and background alerts are off: `"Alerts disabled · Settings"` with optional helper `"Add Tidebound to Home Screen for locked-screen alerts."`
  - Otherwise when background alerts (or `stopAlarms`) are off: **`Alerts disabled · Settings`** — where `Settings` is a compact hairline `<Link href="/settings#notifications">` (not a standalone button). In-tab alarm banners/toasts continue working while the tab stays open.

---

## 4. `/settings` Page Specification

Single-column stack (`max-width: 720px`) using existing `surface-1`, `border`, and hairline spacing tokens. Sections in order:

### 4.1 Notifications (`#notifications`)
- **Master toggle: `Background alerts`** (`enabled: boolean`, default `false`)
  - Status line beneath the toggle by `detectPushEnvironment()` state:
    - `supported` + ON: `"Active on this device. Works with the screen locked."`
    - `supported` + OFF: `"Off. Turn on to receive alerts when Tidebound is closed."`
    - `ios-install-required`: `"Add Tidebound to your Home Screen in Safari (Share → Add to Home Screen) to turn on locked-screen alerts on iPhone or iPad."` *(toggle disabled)*
    - `denied`: `"Notifications are blocked in your browser settings. Allow notifications for this site to turn on alerts."` *(toggle disabled)*
    - `unsupported`: `"Background web push is not supported in this browser."` *(toggle disabled)*
  - **Turning ON:** Runs `ensurePushSubscription({ requestPermission: true })`. On permission grant, persists `enabled: true` and immediately registers any currently armed Stop Alarms and active Train Sync room according to the category toggles below. On denial/cancel, keeps `enabled: false` and shows feedback.
  - **Turning OFF:** Persists `enabled: false`, calls `unregisterAlarmPush` / `unregisterSyncPush` for active registrations, and unsubscribes the browser `PushSubscription` (`sub.unsubscribe()`).
- **3 Category toggles** (muted and disabled while master `enabled` is `false`):
  1. **Stop alarms** (`stopAlarms: boolean`, default `true`) — Arrival alerts (`1`/`2`/`5` min before stop), ≥3 min delay shifts, skipped stops, and canceled trains.
  2. **Train Sync — Critical & boarding** (`syncCritical: boolean`, default `true`) — Broken plan, missed/canceled train, no service remaining, 5-min boarding prompts, host nudges, and room ended/removed.
  3. **Train Sync — Room updates** (`syncUpdates: boolean`, default `true`) — Rider joined/left, destination suggestions/resolutions, settings changes, and routine plan updates.
  - Updating any category toggle immediately syncs active registrations (e.g., turning off `stopAlarms` unregisters active alarm pushes; toggling `syncCritical` / `syncUpdates` updates or removes the active sync watcher).
- **Test push action (visible when `enabled` is `true`):** `"Send test alert"` secondary button calling `sendTestPushNotification()` with inline confirmation or error copy.

### 4.2 Appearance & Defaults
- **Theme:** `SegmentedControl` with `Dark` / `Light` / `System` (exposes `"system"` mode already supported by `PreferencesProvider`).
- **Default fare category:** `SegmentedControl` (`Clipper` / `Youth` / `Senior` / `START`) reading/writing `STORAGE_KEYS.fareCategory`.
- **Default stop alarm lead time:** `SegmentedControl` (`1 min` / `2 min` / `5 min`, default `2 min`) stored in `STORAGE_KEYS.defaultAlarmLeadMin`, used as the initial selection in `StopAlarmCard`.
- **Home feature guide:** Toggle `"Show 'What Tidebound does' on Home"` reading/writing `STORAGE_KEYS.showHomeFeatures`.

### 4.3 Offline & Saved Data
- **Offline street map:** Embedded status + download/remove card reusing `offline-map.ts` (`getOfflineMapStatus`, `fetchOfflineMapSize`, `saveOfflineMap`, `removeOfflineMap`), making offline map download discoverable outside `/map`.
- **Local cleanup controls:**
  - Saved stations count + link to `/departures` to manage/reorder stations.
  - `"Clear recent stations"` button (disabled when `recentStations` is empty).
  - `"Restore dismissed advisories"` button (disabled when `dismissedAlerts` is empty).

### 4.4 Export & Import Data (Base64)
Portable device-to-device transfer using a versioned, prefixed UTF-8 Base64 payload (`zero server storage`):

- **Format:** `TB1:<base64>` where `<base64>` encodes UTF-8 bytes (`TextEncoder` / `TextDecoder`, not naive `btoa(str)` so Unicode station/UI strings never throw) of compact JSON:
  ```json
  {
    "v": 1,
    "exportedAt": 1733336605000,
    "data": {
      "theme": "dark",
      "savedStations": ["EMBR", "ROCK"],
      "recentStations": ["POWL"],
      "dismissedAlerts": [],
      "fareCategory": "clipper",
      "showHomeFeatures": "0",
      "defaultAlarmLeadMin": 2,
      "notificationPrefs": {
        "enabled": true,
        "stopAlarms": true,
        "syncCritical": true,
        "syncUpdates": true
      }
    }
  }
  ```
- **Included vs excluded keys:**
  - **Included:** Durable user preferences (`theme`, `savedStations`, `recentStations`, `dismissedAlerts`, `fareCategory`, `showHomeFeatures`, `defaultAlarmLeadMin`, `notificationPrefs`). Typical encoded length: ~180–400 chars.
  - **Excluded:**
    - `syncTokens`, `syncRiders`, `activeSync`, `syncProgressQueue` — ephemeral 4h bearer credentials and session state should not be copied into notes/clipboards or shared unintentionally.
    - `stopAlarms` — tied to a live trip and this browser's push subscription.
    - `offlineOverlay`, `offlineAlerts`, `serverClockOffset`, `disclaimer`, `heroPlayed` — large transient caches and per-device/per-launch flags.
- **Export UI:** `"Copy backup code"` primary/secondary button (clipboard copy + toast) and a collapsible read-only monospace field for manual selection/copy.
- **Import UI:**
  1. Textarea/input to paste a `TB1:...` string (strips whitespace, caps raw input length at `16 KB`).
  2. Strict validation: checks `TB1:` prefix, decodes UTF-8 Base64, validates `v === 1`, validates enum values (`theme`, `fareCategory`, `1 | 2 | 5`), filters `savedStations` / `recentStations` against known BART station IDs (capped to max lengths `10` / `5`), and sanitizes boolean notification flags. Invalid strings show an inline error without touching existing storage.
  3. Shows a concise preview summary before/upon applying (e.g. `"2 saved stations · Clipper fare · Dark theme"`) and updates `PreferencesProvider` + DOM theme immediately without a full reload.
  4. **Push permission note on import:** Importing `notificationPrefs.enabled = true` on a new browser cannot silently grant OS notification permission. When imported on a device where `Notification.permission !== "granted"`, keep the imported category preferences (`stopAlarms`, `syncCritical`, `syncUpdates`), set effective `enabled` to `false` (or mark permission needed), and show `"Imported alert preferences. Turn on Background alerts above to authorize this device."`
- **Reset:** `"Reset local data"` at the bottom (inline 2-click confirmation) clears `tidebound.*` keys from `localStorage` and unsubscribes push.

---

## 5. Dashboard Top Strip: Upcoming Notifications & Events (`/`)

Currently on `/`, active Train Sync sits inside `.quickArea` (which appears below Departures on mobile) and active Stop Alarms only show the first alarm below the network graphic at the bottom of mobile.

### New `Upcoming` strip
- **Placement:** Rendered at the top of `.dashboardSection`, directly **above** `.dashboardGrid` (full width), so active rides and alarms appear first on both mobile and desktop.
- **Zero-clutter empty state:** Renders nothing (`null`) when there are **0 armed Stop Alarms** and **no active Train Sync session**.
- **Items shown:**
  1. **Active Stop Alarms** (all `ARMED` alarms, sorted by soonest `alarmSec`):
     - Line badge + `"Stop alarm · <Station Name>"`
     - Countdown + arrival clock (`"In 4 min · 6:15 PM"`), plus delivery state pill/caption (`"Background"` when registered, or **`"Alerts disabled · Settings"`** linking to `/settings#notifications` when background stop-alarm push is off).
     - Actions: `"Track"` link (`/map?train=...`) and compact `×` cancel `IconButton` (cancels local alarm + unregisters push, with undo toast).
  2. **Active Train Sync** (when `activeSync` + `activeSyncSession` exist):
     - `SignalGlyph` (`fine` / `attention` / `critical`) + `"Train Sync · <CODE>"`
     - Next upcoming event line derived from session progress (`formatActiveSyncSummary`), e.g. next boarding time, meet station/time, pending change request, or broken-plan prompt.
     - Action: `"Open"` link (`/sync/[code]`).
- **Layout:** Compact single-row cards (~56–64px tall each); single-column stack on mobile, 2-column grid on desktop (`>= 1024px`) when 2+ items are active.
- **De-duplication:** Remove the redundant `alarmStatusCard` below `NetworkGraphic` in `HomeView.tsx`. (Keep `"Continue sync"` inside `quickBar` or keep quick sync slot cleanly switching to a compact `"View sync"` link when the Upcoming strip is present so quick-bar layout doesn't jump.)

---

## 6. Compact Mobile Line-Status & Advisory Banners

### 6.1 `LineStatusStrip`
Replaces the 3×2 mobile grid (~114px tall) with a **single hairline bar (~32–36px tall, ~70% height reduction)** below `< 768px`:

- **Mobile (`< 768px`):**
  - **All 6 lines clear (0 advisories):** One single-line `<Link href="/alerts">` (`height: 34px`):
    - Left: 6 mini line color bars (`12px × 3px`, `gap: 3px`) + `"All 6 lines clear"` (`12px`, `var(--text-2)`).
    - Right: `"Alerts ›"` (`12px`, `var(--text-3)`).
  - **1+ lines with advisories:** Single `36px` horizontal bar:
    - Affected line(s) rendered as compact pills (`[● Yellow · 1]` / `[— Red · 2]`) linking directly to `/alerts?line=<id>`.
    - Unmarked lines collapsed to `"Others clear"` + `"Alerts ›"` link to `/alerts`.
- **Compact desktop (`768px – 1023px`):** Single 6-column row (`grid-template-columns: repeat(6, minmax(0, 1fr))`) with compact padding (`8px 4px`) so it never stacks into 2 rows at tablet widths.
- **Desktop (`>= 1024px`):** Keep the current 6-column full strip unchanged.

### 6.2 `AdvisoryBar`
When a live GTFS-RT alert banner appears above the header on `/`:
- **Mobile (`< 768px`):** Compact **single-line `36px` height** (`min-height: 36px`, `padding-block: 4px`):
  - Replace full line name tags (`Yellow`, `Orange`, etc.) with compact `8px` line color dots/bars on mobile.
  - Single-line truncated headline (`white-space: nowrap; text-overflow: ellipsis`) wrapped in `<Link href="/alerts#<id>">` so the `"Details"` link can hide on mobile.
  - Compress `"and N more"` to `"+N"`.
  - Keep `×` dismiss button (`32×32` hit area).
- **Desktop (`>= 768px`):** Unchanged.

---

## 7. Storage Keys & Backend Changes

### 7.1 `packages/bart-ui/src/copy.ts` (`STORAGE_KEYS`)
Add two keys:
- `notificationPrefs: "tidebound.notificationPrefs"` — JSON `{ enabled: boolean, stopAlarms: boolean, syncCritical: boolean, syncUpdates: boolean }`
- `defaultAlarmLeadMin: "tidebound.defaultAlarmLeadMin"` — `"1" | "2" | "5"`

### 7.2 Backend push category filtering (`apps/backend`)
Add backwards-compatible per-room category filtering on `POST /v1/push/sync/:code`:

- **Request body extension (`pushSyncBodySchema` in `routes/v1.ts`):**
  ```ts
  syncCategories: z
    .object({
      critical: z.boolean(),
      updates: z.boolean(),
    })
    .optional()
  ```
- **Storage (`SyncWatcherRegistration` in `push-service.ts`):** Default `syncCategories` to `{ critical: true, updates: true }` when omitted so existing clients keep receiving all sync pushes. Persist alongside existing watcher fields in `push-state.json`.
- **Delivery check (`WebPushService.notifySyncEvent`):**
  For each watcher, evaluate `const critical = isCriticalSyncPush(evt)` (already implemented for rate-limiting). Skip delivery when `critical ? !cats.critical : !cats.updates`. Still return early without consuming `syncRoomPushLimiter` when zero watchers match after filtering.

---

## 8. Implementation File Map & Verification Plan

### Files to add / modify
- `packages/bart-ui/src/copy.ts`
- `apps/backend/src/push/push-service.ts`, `push-service.test.ts`, `routes/v1.ts`, `apps/backend/README.md`
- `apps/web/src/lib/preferences.tsx`, `lib/push.ts`, new `lib/settings-transfer.ts`, new `lib/settings-transfer.test.ts`
- `apps/web/src/app/settings/page.tsx`, `components/pages/SettingsView.tsx`, `components/pages/SettingsView.module.css`
- `apps/web/src/components/shell/Header.tsx`, `Footer.tsx`, `AdvisoryBar.tsx`, `Shell.module.css`
- `apps/web/src/components/pages/HomeView.tsx`, `HomeView.module.css`, `AlertsView.tsx`, `SyncRoomView.tsx`
- `apps/web/src/components/transit/StopAlarmCard.tsx`, `LineStatusStrip.tsx`, `LineStatusStrip.module.css`
- Docs update on completion: `docs/DESIGN.md`, `docs/PLAN.md` / `docs/plan.html` if navigation/routes change.

### Verification when implemented
1. **Unit & integration tests:**
   - Base64 UTF-8 encode/decode roundtrip, corrupted/oversized/unknown-station rejection, and credential/cache exclusion in `settings-transfer.test.ts`.
   - `WebPushService` filtering across all 4 `syncCategories` combinations (`{ critical: true, updates: false }`, `{ critical: false, updates: true }`, etc.) in `push-service.test.ts`.
   - Full `pnpm check` (lint, typecheck, test, Next.js & backend builds).
2. **Visual & responsive browser verification (local worktree dev server):**
   - Check navbar at `375px`, `768px` (gear icon, zero crowding), and `1280px` (`Settings` link).
   - Check compact mobile `LineStatusStrip` + `AdvisoryBar` height vs departures fold on `375px`.
   - Check Dashboard Upcoming strip with active alarm (`Alerts disabled · Settings` vs `Background`) + active sync.
   - Check `/settings` end-to-end (toggles, export copy, import preview/apply, offline map status).
