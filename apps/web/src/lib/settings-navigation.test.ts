import { describe, expect, it } from "vitest";

import {
  PREVIOUS_ROUTE_STORAGE_KEY,
  readStoredPreviousRoute,
  resolveNotificationBellHref,
  resolveSettingsGearHref,
  shouldRecordPreviousNotificationRoute,
  shouldRecordPreviousRoute,
  writeStoredPreviousRoute,
} from "./settings-navigation";

describe("settings-navigation", () => {
  it("routes to /settings when currently on any non-settings page", () => {
    expect(resolveSettingsGearHref("/", "/map")).toBe("/settings");
    expect(resolveSettingsGearHref("/map", "/plan")).toBe("/settings");
    expect(resolveSettingsGearHref("/sync/ABCD", null)).toBe("/settings");
  });

  it("routes back to the previous non-settings page when on /settings", () => {
    expect(resolveSettingsGearHref("/settings", "/map")).toBe("/map");
    expect(resolveSettingsGearHref("/settings", "/plan?from=POWL&to=DBRK")).toBe(
      "/plan?from=POWL&to=DBRK",
    );
    expect(resolveSettingsGearHref("/settings/", "/departures")).toBe("/departures");
  });

  it("falls back to / when on /settings with no valid previous route", () => {
    expect(resolveSettingsGearHref("/settings", null)).toBe("/");
    expect(resolveSettingsGearHref("/settings", undefined)).toBe("/");
    expect(resolveSettingsGearHref("/settings", "")).toBe("/");
    expect(resolveSettingsGearHref("/settings", "/settings")).toBe("/");
    expect(resolveSettingsGearHref("/settings", "/settings#notifications")).toBe("/");
    expect(resolveSettingsGearHref("/settings", "//evil.example")).toBe("/");
    expect(resolveSettingsGearHref("/settings", "https://evil.example")).toBe("/");
  });

  it("only records non-settings internal routes", () => {
    expect(shouldRecordPreviousRoute("/")).toBe(true);
    expect(shouldRecordPreviousRoute("/map")).toBe(true);
    expect(shouldRecordPreviousRoute("/plan?from=EMBR")).toBe(true);
    expect(shouldRecordPreviousRoute("/settings")).toBe(false);
    expect(shouldRecordPreviousRoute("/settings/")).toBe(false);
    expect(shouldRecordPreviousRoute("/settings#notifications")).toBe(false);
    expect(shouldRecordPreviousRoute("//evil.example")).toBe(false);
  });

  it("reads and writes the previous route safely via storage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    expect(readStoredPreviousRoute(storage)).toBeNull();

    writeStoredPreviousRoute(storage, "/settings");
    expect(store.has(PREVIOUS_ROUTE_STORAGE_KEY)).toBe(false);

    writeStoredPreviousRoute(storage, "/map?line=YELLOW");
    expect(readStoredPreviousRoute(storage)).toBe("/map?line=YELLOW");

    const throwingStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(() => writeStoredPreviousRoute(throwingStorage, "/map")).not.toThrow();
    expect(readStoredPreviousRoute(throwingStorage)).toBeNull();
  });

  it("toggles header notification bell between /notifications and previous non-notifications route", () => {
    expect(resolveNotificationBellHref("/", "/map")).toBe("/notifications");
    expect(resolveNotificationBellHref("/settings", "/alerts")).toBe("/notifications");
    expect(resolveNotificationBellHref("/notifications", "/map?line=BLUE")).toBe("/map?line=BLUE");
    expect(resolveNotificationBellHref("/notifications", "/notifications")).toBe("/");
    expect(resolveNotificationBellHref("/notifications", null)).toBe("/");
    expect(shouldRecordPreviousNotificationRoute("/notifications")).toBe(false);
    expect(shouldRecordPreviousNotificationRoute("/settings")).toBe(true);
  });
});
