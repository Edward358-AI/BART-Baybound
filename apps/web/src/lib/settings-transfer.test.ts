import { stations } from "@tidebound/bart-data";
import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { describe, expect, it } from "vitest";

import {
  BACKUP_PREFIX,
  decodeSettingsBackup,
  encodeSettingsBackup,
  MAX_BACKUP_CODE_LENGTH,
  type ExportedSettingsData,
} from "./settings-transfer";

const VALID_STATION_IDS = new Set(stations.map((s) => s.id));

describe("settings Base64 export / import", () => {
  const sample: ExportedSettingsData = {
    theme: "system",
    savedStations: ["EMBR", "ROCK"],
    recentStations: ["POWL", "19TH"],
    dismissedAlerts: ["alert-αβγ-✓"],
    fareCategory: "youth",
    showHomeFeatures: false,
    defaultAlarmLeadMin: 5,
    notificationPrefs: {
      enabled: true,
      stopAlarms: true,
      syncCritical: true,
      syncUpdates: false,
    },
  };

  it("roundtrips settings through TB1 Base64 encoding including Unicode strings", () => {
    const code = encodeSettingsBackup(sample, 1_733_336_605_000);
    expect(code.startsWith(BACKUP_PREFIX)).toBe(true);

    const formatted = `${code.slice(0, 20)}\n  ${code.slice(20)}  `;
    const decoded = decodeSettingsBackup(formatted, VALID_STATION_IDS);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.data).toEqual(sample);
    expect(decoded.summary).toBe("2 saved stations · Youth fare · System theme");
  });

  it("never includes ephemeral tokens, live alarms, or offline caches in exported payload", () => {
    const polluted = {
      ...sample,
      [STORAGE_KEYS.syncTokens]: { K7P4M2: "secret-bearer" },
      [STORAGE_KEYS.syncRiders]: { K7P4M2: "rider-1" },
      [STORAGE_KEYS.activeSync]: { code: "K7P4M2", expiresAtMs: 999999 },
      [STORAGE_KEYS.stopAlarms]: [{ tripId: "trip-secret-999" }],
      [STORAGE_KEYS.offlineOverlay]: { trips: {} },
    } as unknown as ExportedSettingsData;

    const code = encodeSettingsBackup(polluted);
    const jsonText = Buffer.from(code.slice(BACKUP_PREFIX.length), "base64").toString("utf8");
    expect(jsonText).not.toContain("secret-bearer");
    expect(jsonText).not.toContain("K7P4M2");
    expect(jsonText).not.toContain("offlineOverlay");
    expect(jsonText).not.toContain("trip-secret-999");
    expect(jsonText).not.toContain(STORAGE_KEYS.stopAlarms);
  });

  it("filters unknown stations and enforces list limits safely", () => {
    const rawPayload = {
      v: 1,
      data: {
        ...sample,
        savedStations: [
          "embr",
          "FAKE1",
          "EMBR",
          "MONT",
          "POWL",
          "CIVC",
          "16TH",
          "24TH",
          "GLEN",
          "BALB",
          "DALY",
          "COLM",
          "SSAN",
        ],
        recentStations: ["12TH", "BAD", "19TH", "MCAR", "ROCK", "ORIN", "LAFY"],
      },
    };
    const code = `${BACKUP_PREFIX}${Buffer.from(JSON.stringify(rawPayload), "utf8").toString("base64")}`;
    const decoded = decodeSettingsBackup(code, VALID_STATION_IDS);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    expect(decoded.data.savedStations).toHaveLength(10);
    expect(decoded.data.savedStations).not.toContain("FAKE1");
    expect(decoded.data.recentStations).toEqual(["12TH", "19TH", "MCAR", "ROCK", "ORIN"]);
  });

  it("rejects empty, wrong prefix, corrupted base64, wrong version, invalid enums, and oversized strings", () => {
    expect(decodeSettingsBackup("   ", VALID_STATION_IDS).ok).toBe(false);
    expect(decodeSettingsBackup("BAD:abc", VALID_STATION_IDS).ok).toBe(false);
    expect(decodeSettingsBackup("TB1:!!!not-base64!!!", VALID_STATION_IDS).ok).toBe(false);

    const badVer = `${BACKUP_PREFIX}${Buffer.from(JSON.stringify({ v: 2, data: sample })).toString("base64")}`;
    expect(decodeSettingsBackup(badVer, VALID_STATION_IDS).ok).toBe(false);

    const badEnum = `${BACKUP_PREFIX}${Buffer.from(
      JSON.stringify({ v: 1, data: { ...sample, fareCategory: "free" } }),
    ).toString("base64")}`;
    expect(decodeSettingsBackup(badEnum, VALID_STATION_IDS).ok).toBe(false);

    const tooBig = `${BACKUP_PREFIX}${"A".repeat(MAX_BACKUP_CODE_LENGTH + 1)}`;
    expect(decodeSettingsBackup(tooBig, VALID_STATION_IDS).ok).toBe(false);
  });

  it("accepts lowercase or mixed-case tb1: prefix without altering base64 payload", () => {
    const encoded = encodeSettingsBackup(sample, 1_700_000_000_000);
    const lowercasePrefix = `tb1:${encoded.slice(BACKUP_PREFIX.length)}`;
    const mixedPrefix = `Tb1:${encoded.slice(BACKUP_PREFIX.length)}`;

    const fromLower = decodeSettingsBackup(lowercasePrefix, VALID_STATION_IDS);
    const fromMixed = decodeSettingsBackup(mixedPrefix, VALID_STATION_IDS);

    expect(fromLower.ok).toBe(true);
    expect(fromMixed.ok).toBe(true);
    if (fromLower.ok) {
      expect(fromLower.data.theme).toBe(sample.theme);
      expect(fromLower.data.savedStations).toEqual(sample.savedStations);
    }
  });
});
