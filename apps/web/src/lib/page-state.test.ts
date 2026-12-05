import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { describe, expect, it } from "vitest";

import {
  clearPageState,
  clearTextDrafts,
  handleStandaloneResume,
  PAGE_STATE_TTL_MS,
  readPageSlice,
  readTextDraft,
  resolveAlertsInitialState,
  resolveDeparturesStation,
  resolveMapInitialState,
  resolvePlanInitialState,
  resolveStationDetailSelection,
  resolveSyncHomeMobileTab,
  shouldResetTextDraftsOnResume,
  subscribeTextDraftReset,
  TEXT_DRAFT_BACKGROUND_RESET_MS,
  writePageSlice,
  writeTextDraft,
  type StorageLike,
} from "./page-state";

function makeMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key) {
      return store.get(key) ?? null;
    },
    setItem(key, value) {
      store.set(key, value);
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

describe("page-state persistence & URL precedence", () => {
  const baseNow = 1_764_000_000_000;

  it("saves independent page slices without clobbering sibling pages", () => {
    const storage = makeMemoryStorage();

    writePageSlice("departures", { selectedStation: "EMBR" }, baseNow, storage);
    writePageSlice(
      "alerts",
      { sourceFilter: "elevator", lineFilter: "yellow", stationFilter: "POWL" },
      baseNow + 1_000,
      storage,
    );

    expect(storage.store.has(STORAGE_KEYS.pageState)).toBe(true);
    expect(readPageSlice("departures", baseNow + 2_000, storage)).toEqual({
      selectedStation: "EMBR",
    });
    expect(readPageSlice("alerts", baseNow + 2_000, storage)).toEqual({
      sourceFilter: "elevator",
      lineFilter: "yellow",
      stationFilter: "POWL",
    });
  });

  it("expires stale slices past PAGE_STATE_TTL_MS and ignores corrupt JSON", () => {
    const storage = makeMemoryStorage();
    writePageSlice(
      "stations",
      { viewMode: "line", selectedLineId: "red", reversed: true },
      baseNow,
      storage,
    );

    expect(readPageSlice("stations", baseNow + PAGE_STATE_TTL_MS - 1, storage)).toEqual({
      viewMode: "line",
      selectedLineId: "red",
      reversed: true,
    });
    expect(readPageSlice("stations", baseNow + PAGE_STATE_TTL_MS + 1, storage)).toBeNull();

    storage.setItem(STORAGE_KEYS.pageState, "{not-valid-json");
    expect(readPageSlice("stations", baseNow, storage)).toBeNull();

    clearPageState(storage);
    expect(storage.store.has(STORAGE_KEYS.pageState)).toBe(false);
  });

  it("keeps text box drafts in SPA memory across route changes and resets them on reload", () => {
    const storage = makeMemoryStorage();
    clearTextDrafts();

    writePageSlice(
      "stations",
      { viewMode: "line", selectedLineId: "yellow", reversed: false },
      baseNow,
      storage,
    );
    writeTextDraft("stations", { query: "oak" });
    writeTextDraft("syncHome", { startName: "Edward", rawCode: "K7P", joinName: "Maya" });
    writeTextDraft("syncRoom", { byCode: { K7P4M2: { joinName: "Alex" } } });

    expect(readTextDraft("stations")).toEqual({ query: "oak" });
    expect(readTextDraft("syncHome")).toEqual({
      startName: "Edward",
      rawCode: "K7P",
      joinName: "Maya",
    });
    expect(readTextDraft("syncRoom")).toEqual({ byCode: { K7P4M2: { joinName: "Alex" } } });

    // Simulated full reload (Ctrl+R) clears in-memory text drafts while keeping localStorage slices
    clearTextDrafts();
    expect(readTextDraft("stations")).toBeNull();
    expect(readTextDraft("syncHome")).toBeNull();
    expect(readTextDraft("syncRoom")).toBeNull();
    expect(readPageSlice("stations", baseNow + 1_000, storage)).toEqual({
      viewMode: "line",
      selectedLineId: "yellow",
      reversed: false,
    });
  });

  it("resets text drafts on standalone PWA resume only after the background grace window", () => {
    clearTextDrafts();
    writeTextDraft("syncHome", { startName: "Edward", rawCode: "K7P4M2", joinName: "" });

    let notified = 0;
    const unsub = subscribeTextDraftReset(() => {
      notified += 1;
    });

    // Brief app switch in standalone mode (e.g. copying a code from Messages): keep drafts
    expect(
      shouldResetTextDraftsOnResume({
        standalone: true,
        hiddenAtMs: baseNow,
        resumedAtMs: baseNow + TEXT_DRAFT_BACKGROUND_RESET_MS - 1_000,
      }),
    ).toBe(false);
    expect(
      handleStandaloneResume({
        standalone: true,
        hiddenAtMs: baseNow,
        resumedAtMs: baseNow + 15_000,
      }),
    ).toBe(false);
    expect(readTextDraft("syncHome")).toEqual({
      startName: "Edward",
      rawCode: "K7P4M2",
      joinName: "",
    });
    expect(notified).toBe(0);

    // Non-standalone browser tab backgrounding does not wipe text drafts
    expect(
      shouldResetTextDraftsOnResume({
        standalone: false,
        hiddenAtMs: baseNow,
        resumedAtMs: baseNow + TEXT_DRAFT_BACKGROUND_RESET_MS + 60_000,
      }),
    ).toBe(false);

    // Standalone PWA returned to after closing/minimizing >= grace window resets drafts & notifies views
    expect(
      handleStandaloneResume({
        standalone: true,
        hiddenAtMs: baseNow,
        resumedAtMs: baseNow + TEXT_DRAFT_BACKGROUND_RESET_MS,
      }),
    ).toBe(true);
    expect(readTextDraft("syncHome")).toBeNull();
    expect(notified).toBe(1);

    unsub();
  });

  it("strips any legacy text box fields from stations, syncHome, and syncRoom slices", () => {
    const storage = makeMemoryStorage();
    storage.setItem(
      STORAGE_KEYS.pageState,
      JSON.stringify({
        stations: {
          updatedAtMs: baseNow,
          data: { query: "oak", viewMode: "line", selectedLineId: "red", reversed: true },
        },
        syncHome: {
          updatedAtMs: baseNow,
          data: {
            mobileTab: "join",
            startOrigin: "FRMT",
            startName: "Edward",
            startDest: "EMBR",
            moreOpen: true,
            nexusHint: null,
            padding: { minMinutes: 5, maxMinutes: 10 },
            rawCode: "ABC123",
            joinOrigin: "HAYW",
            joinName: "Maya",
          },
        },
        syncRoom: {
          updatedAtMs: baseNow,
          data: {
            byCode: {
              ABC123: { joinOrigin: "HAYW", joinName: "Maya", watchOnly: true },
            },
          },
        },
      }),
    );

    expect(readPageSlice("stations", baseNow + 1_000, storage)).toEqual({
      viewMode: "line",
      selectedLineId: "red",
      reversed: true,
    });
    expect(readPageSlice("syncHome", baseNow + 1_000, storage)).toEqual({
      mobileTab: "join",
      startOrigin: "FRMT",
      startDest: "EMBR",
      moreOpen: true,
      nexusHint: null,
      padding: { minMinutes: 5, maxMinutes: 10 },
      joinOrigin: "HAYW",
    });
    expect(readPageSlice("syncRoom", baseNow + 1_000, storage)).toEqual({
      byCode: {
        ABC123: { joinOrigin: "HAYW", watchOnly: true },
      },
    });
  });

  it("restores PlanView state on bare /plan while letting explicit URL params override", () => {
    const fallback = { date: "2026-12-04", time: "15:00" };
    const saved = {
      fromStation: "POWL" as const,
      toStation: "OAKL" as const,
      mode: "depart" as const,
      dateInput: "2026-12-04",
      timeInput: "17:45",
      laterOffsetSec: 1800,
      laterFromSec: 63_900,
      mobileFormOpen: true,
    };

    // Default bare visit with no saved state starts with empty From/To stations
    const emptyPlan = resolvePlanInitialState(
      { from: null, to: null, mode: null, time: null },
      null,
      fallback,
    );
    expect(emptyPlan.fromStation).toBeNull();
    expect(emptyPlan.toStation).toBeNull();

    // Bare navigation restores everything including scheduled time & pagination
    expect(
      resolvePlanInitialState({ from: null, to: null, mode: null, time: null }, saved, fallback),
    ).toEqual({
      fromStation: "POWL",
      toStation: "OAKL",
      mode: "depart",
      dateInput: "2026-12-04",
      timeInput: "17:45",
      laterOffsetSec: 1800,
      laterFromSec: 63_900,
      mobileFormOpen: true,
      hasScheduledTimeOverride: true,
    });

    // Explicit URL query params (e.g. "Plan from EMBR" link) take precedence over saved state
    const fromLink = resolvePlanInitialState(
      { from: "EMBR", to: "MONT", mode: "now", time: null },
      saved,
      fallback,
    );
    expect(fromLink.fromStation).toBe("EMBR");
    expect(fromLink.toStation).toBe("MONT");
    expect(fromLink.mode).toBe("now");
    expect(fromLink.dateInput).toBe("2026-12-04");
    expect(fromLink.timeInput).toBe("15:00");
    expect(fromLink.laterOffsetSec).toBe(0);
    expect(fromLink.hasScheduledTimeOverride).toBe(false);
  });

  it("restores AlertsView filters unless URL query params specify them", () => {
    const saved = {
      sourceFilter: "elevator" as const,
      lineFilter: "blue",
      stationFilter: "BAYF" as const,
    };

    expect(resolveAlertsInitialState({ type: null, line: null, station: null }, saved)).toEqual(
      saved,
    );

    expect(
      resolveAlertsInitialState({ type: "gtfs-rt", line: "red", station: null }, saved),
    ).toEqual({
      sourceFilter: "gtfs-rt",
      lineFilter: "red",
      stationFilter: "BAYF",
    });
  });

  it("restores MapView state & viewport on bare /map and lets train/station links override", () => {
    const saved = {
      selectedLineFilter: "yellow",
      selectedTripId: "TRIP-99",
      selectedStationId: "12TH" as const,
      selectedDisruptionId: null,
      followedTripId: "TRIP-99",
      showList: true,
      showAlarm: false,
      sheetSnap: "full" as const,
      desktopCollapsed: true,
      desktopWidth: 420,
      viewport: { center: [-122.27, 37.8] as [number, number], zoom: 12.5 },
    };
    const clamp = (w: number) => Math.max(280, Math.min(480, w));

    const bare = resolveMapInitialState(
      { line: null, train: null, station: null, follow: false },
      saved,
      clamp,
    );
    expect(bare.selectedLineFilter).toBe("yellow");
    expect(bare.selectedTripId).toBe("TRIP-99");
    expect(bare.selectedStationId).toBe("12TH");
    expect(bare.followedTripId).toBe("TRIP-99");
    expect(bare.showList).toBe(true);
    expect(bare.sheetSnap).toBe("full");
    expect(bare.desktopCollapsed).toBe(true);
    expect(bare.desktopWidth).toBe(420);
    expect(bare.viewport).toEqual({ center: [-122.27, 37.8], zoom: 12.5 });

    // Explicit ?station=EMBR must focus that station cleanly instead of restoring saved train/viewport
    const stationLink = resolveMapInitialState(
      { line: null, train: null, station: "EMBR", follow: false },
      saved,
      clamp,
    );
    expect(stationLink.selectedStationId).toBe("EMBR");
    expect(stationLink.selectedTripId).toBeNull();
    expect(stationLink.followedTripId).toBeNull();
    expect(stationLink.sheetSnap).toBe("half");
    expect(stationLink.viewport).toBeNull();
    expect(stationLink.selectedLineFilter).toBe("yellow");
  });

  it("validates DeparturesView & StationDetailView saved selections against available options", () => {
    expect(resolveDeparturesStation("EMBR", ["FRMT", "EMBR", "POWL"])).toBe("EMBR");
    expect(resolveDeparturesStation("DELN", ["FRMT", "EMBR"])).toBe("FRMT");
    expect(resolveDeparturesStation("EMBR", [])).toBeNull();

    const groups = [
      {
        dayType: "weekday" as const,
        destinations: [
          { headsign: "Antioch", lineId: "yellow" },
          { headsign: "Millbrae", lineId: "yellow" },
        ],
      },
      {
        dayType: "saturday" as const,
        destinations: [{ headsign: "Daly City", lineId: "blue" }],
      },
    ];
    expect(
      resolveStationDetailSelection(
        { dayType: "saturday", selectedDestKey: "Daly City::blue" },
        groups,
      ),
    ).toEqual({ dayType: "saturday", selectedDestKey: "Daly City::blue" });

    expect(
      resolveStationDetailSelection({ dayType: "sunday", selectedDestKey: "Unknown::red" }, groups),
    ).toEqual({ dayType: "weekday", selectedDestKey: "Antioch::yellow" });
  });

  it("resets Train Sync mobileTab to 'start' on reload/close when no sync is active, keeping it across navigation", () => {
    // Switching pages inside the app preserves draft mobileTab even without an active sync
    expect(
      resolveSyncHomeMobileTab({
        hasActiveSync: false,
        savedMobileTab: "join",
        draftMobileTab: "join",
      }),
    ).toBe("join");

    // Full reload / iOS app close (no draftMobileTab) resets to "start" when no sync is active
    expect(
      resolveSyncHomeMobileTab({
        hasActiveSync: false,
        savedMobileTab: "join",
        draftMobileTab: null,
      }),
    ).toBe("start");

    // When an active sync exists, saved mobileTab can persist across reload
    expect(
      resolveSyncHomeMobileTab({
        hasActiveSync: true,
        savedMobileTab: "join",
        draftMobileTab: null,
      }),
    ).toBe("join");
  });

  it("defaults page-state storage to window.localStorage so iOS app close keeps non-text state", () => {
    const localMock = makeMemoryStorage();
    const sessionMock = makeMemoryStorage();
    const origWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { localStorage: localMock, sessionStorage: sessionMock },
    });
    try {
      writePageSlice("home", {
        fromStation: null,
        toStation: null,
        activeTabId: "sync",
        carouselIndex: 2,
        previewStationId: "EMBR",
      });
      expect(localMock.store.has(STORAGE_KEYS.pageState)).toBe(true);
      expect(sessionMock.store.has(STORAGE_KEYS.pageState)).toBe(false);
      expect(readPageSlice("home")?.carouselIndex).toBe(2);
    } finally {
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, "window", { configurable: true, value: origWindow });
      }
    }
  });
});
