import type { StationId } from "@tidebound/bart-data";
import type { FareCategoryKey } from "@tidebound/bart-math";
import type { ThemeMode } from "@tidebound/bart-ui";

export interface NotificationPrefs {
  enabled: boolean;
  stopAlarms: boolean;
  syncCritical: boolean;
  syncUpdates: boolean;
}

export type AlarmLeadMinutes = 1 | 2 | 5;

export interface ExportedSettingsData {
  theme: ThemeMode;
  savedStations: StationId[];
  recentStations: StationId[];
  dismissedAlerts: string[];
  fareCategory: FareCategoryKey;
  showHomeFeatures: boolean;
  defaultAlarmLeadMin: AlarmLeadMinutes;
  notificationPrefs: NotificationPrefs;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  enabled: false,
  stopAlarms: true,
  syncCritical: true,
  syncUpdates: true,
};

export const BACKUP_PREFIX = "TB1:";
export const MAX_BACKUP_CODE_LENGTH = 16_384;
const MAX_SAVED_STATIONS = 10;
const MAX_RECENT_STATIONS = 5;
const MAX_DISMISSED_ALERTS = 50;

const VALID_THEMES = new Set<ThemeMode>(["dark", "light", "system"]);
const VALID_FARES = new Set<FareCategoryKey>(["clipper", "youth", "senior", "start"]);

const FARE_LABELS: Record<FareCategoryKey, string> = {
  clipper: "Clipper",
  youth: "Youth",
  senior: "Senior / RTC",
  start: "START",
};

const THEME_LABELS: Record<ThemeMode, string> = {
  dark: "Dark",
  light: "Light",
  system: "System",
};

export function parseNotificationPrefs(raw: unknown): NotificationPrefs {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_NOTIFICATION_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_NOTIFICATION_PREFS.enabled,
    stopAlarms:
      typeof obj.stopAlarms === "boolean" ? obj.stopAlarms : DEFAULT_NOTIFICATION_PREFS.stopAlarms,
    syncCritical:
      typeof obj.syncCritical === "boolean"
        ? obj.syncCritical
        : DEFAULT_NOTIFICATION_PREFS.syncCritical,
    syncUpdates:
      typeof obj.syncUpdates === "boolean"
        ? obj.syncUpdates
        : DEFAULT_NOTIFICATION_PREFS.syncUpdates,
  };
}

export function parseAlarmLeadMinutes(raw: unknown): AlarmLeadMinutes {
  if (raw === 1 || raw === "1") return 1;
  if (raw === 5 || raw === "5") return 5;
  return 2;
}

function sanitizeStationList(
  raw: unknown,
  validStationIds: ReadonlySet<string>,
  maxCount: number,
): StationId[] | null {
  if (!Array.isArray(raw)) return null;
  const out: StationId[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const id = item.trim().toUpperCase();
    if (!validStationIds.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id as StationId);
    if (out.length >= maxCount) break;
  }
  return out;
}

function sanitizeDismissedAlerts(raw: unknown): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, 128);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_DISMISSED_ALERTS) break;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Encodes durable user settings into a compact, portable `TB1:` Base64 backup string. */
export function encodeSettingsBackup(
  input: ExportedSettingsData,
  nowMs: number = Date.now(),
): string {
  const cleanData: ExportedSettingsData = {
    theme: VALID_THEMES.has(input.theme) ? input.theme : "dark",
    savedStations: [...new Set(input.savedStations)].slice(0, MAX_SAVED_STATIONS),
    recentStations: [...new Set(input.recentStations)].slice(0, MAX_RECENT_STATIONS),
    dismissedAlerts: [...new Set(input.dismissedAlerts)].slice(0, MAX_DISMISSED_ALERTS),
    fareCategory: VALID_FARES.has(input.fareCategory) ? input.fareCategory : "clipper",
    showHomeFeatures: Boolean(input.showHomeFeatures),
    defaultAlarmLeadMin: parseAlarmLeadMinutes(input.defaultAlarmLeadMin),
    notificationPrefs: parseNotificationPrefs(input.notificationPrefs),
  };

  const payload = {
    v: 1,
    exportedAt: Math.trunc(nowMs),
    data: cleanData,
  };
  const utf8 = new TextEncoder().encode(JSON.stringify(payload));
  return `${BACKUP_PREFIX}${bytesToBase64(utf8)}`;
}

export type DecodeBackupResult =
  | { ok: true; data: ExportedSettingsData; summary: string }
  | { ok: false; error: string };

/** Decodes and strictly validates a `TB1:` Base64 backup string before applying it to `localStorage`. */
export function decodeSettingsBackup(
  rawInput: string,
  validStationIds: ReadonlySet<string>,
): DecodeBackupResult {
  const normalized = rawInput.replace(/\s+/g, "");
  if (!normalized) {
    return { ok: false, error: "Paste a backup code starting with TB1:." };
  }
  if (normalized.length > MAX_BACKUP_CODE_LENGTH) {
    return { ok: false, error: "Backup code is too large." };
  }
  if (!normalized.toUpperCase().startsWith(BACKUP_PREFIX)) {
    return { ok: false, error: "Invalid backup format. Expected a code starting with TB1:." };
  }

  let parsed: unknown;
  try {
    const bytes = base64ToBytes(normalized.slice(BACKUP_PREFIX.length));
    const jsonText = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "Could not read backup code. Check that you copied all of it." };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "Backup data is empty or malformed." };
  }
  const envelope = parsed as Record<string, unknown>;
  if (envelope.v !== 1) {
    return { ok: false, error: "Unsupported backup version." };
  }
  if (!envelope.data || typeof envelope.data !== "object") {
    return { ok: false, error: "Backup data is missing settings." };
  }

  const raw = envelope.data as Record<string, unknown>;
  const theme = raw.theme as ThemeMode;
  const fareCategory = raw.fareCategory as FareCategoryKey;
  if (!VALID_THEMES.has(theme) || !VALID_FARES.has(fareCategory)) {
    return { ok: false, error: "Backup data contains invalid settings." };
  }
  if (raw.defaultAlarmLeadMin !== 1 && raw.defaultAlarmLeadMin !== 2 && raw.defaultAlarmLeadMin !== 5) {
    return { ok: false, error: "Backup data contains an invalid alarm lead time." };
  }

  const savedStations = sanitizeStationList(raw.savedStations, validStationIds, MAX_SAVED_STATIONS);
  const recentStations = sanitizeStationList(
    raw.recentStations,
    validStationIds,
    MAX_RECENT_STATIONS,
  );
  const dismissedAlerts = sanitizeDismissedAlerts(raw.dismissedAlerts);
  if (!savedStations || !recentStations || !dismissedAlerts) {
    return { ok: false, error: "Backup data contains invalid lists." };
  }

  const showHomeFeatures =
    raw.showHomeFeatures === undefined
      ? true
      : typeof raw.showHomeFeatures === "boolean"
        ? raw.showHomeFeatures
        : raw.showHomeFeatures === "1" || raw.showHomeFeatures === "true";

  const notificationPrefs = parseNotificationPrefs(raw.notificationPrefs);

  const data: ExportedSettingsData = {
    theme,
    savedStations,
    recentStations,
    dismissedAlerts,
    fareCategory,
    showHomeFeatures,
    defaultAlarmLeadMin: raw.defaultAlarmLeadMin,
    notificationPrefs,
  };

  const stationText =
    savedStations.length === 1 ? "1 saved station" : `${savedStations.length} saved stations`;
  const summary = `${stationText} · ${FARE_LABELS[fareCategory]} fare · ${THEME_LABELS[theme]} theme`;

  return { ok: true, data, summary };
}
