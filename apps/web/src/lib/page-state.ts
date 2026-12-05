import type { StationId } from "@tidebound/bart-data";
import type { SyncPadding } from "@tidebound/bart-math";
import { STORAGE_KEYS } from "@tidebound/bart-ui";

import type { MapSheetSnap } from "./sheet-drag";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const PAGE_STATE_TTL_MS = 4 * 60 * 60 * 1000;

export interface MapViewportState {
  center: [number, number];
  zoom: number;
}

export interface HomePageState {
  fromStation: StationId | null;
  toStation: StationId | null;
  activeTabId: "arrivals" | "tracking" | "alarms" | "sync";
  carouselIndex: number;
  previewStationId: StationId | null;
}

export interface SyncHomePageState {
  mobileTab: "start" | "join";
  startOrigin: StationId | null;
  startDest: StationId | null;
  moreOpen: boolean;
  nexusHint: StationId | null;
  padding: SyncPadding;
  joinOrigin: StationId | null;
}

export interface SyncRoomJoinDraft {
  joinOrigin: StationId | null;
  watchOnly: boolean;
}

export interface SyncRoomPageState {
  byCode: Record<string, SyncRoomJoinDraft>;
}

export interface PlanPageState {
  fromStation: StationId | null;
  toStation: StationId | null;
  mode: "now" | "depart" | "arrive";
  dateInput: string;
  timeInput: string;
  laterOffsetSec: number;
  laterFromSec: number | null;
  mobileFormOpen: boolean;
}

export interface DeparturesPageState {
  selectedStation: StationId | null;
}

export interface MapPageState {
  selectedLineFilter: string | null;
  selectedTripId: string | null;
  selectedStationId: StationId | null;
  selectedDisruptionId: string | null;
  followedTripId: string | null;
  showList: boolean;
  showAlarm: boolean;
  sheetSnap: MapSheetSnap;
  desktopCollapsed: boolean;
  desktopWidth: number;
  viewport: MapViewportState | null;
}

export interface AlertsPageState {
  sourceFilter: "all" | "gtfs-rt" | "elevator";
  lineFilter: string | null;
  stationFilter: StationId | null;
}

export interface StationsDirectoryPageState {
  viewMode: "az" | "line";
  selectedLineId: string;
  reversed: boolean;
}

export interface StationDetailEntry {
  dayType: "weekday" | "saturday" | "sunday";
  selectedDestKey: string;
}

export interface StationDetailPageState {
  byStationId: Record<string, StationDetailEntry>;
}

export interface PageStateMap {
  home: HomePageState;
  syncHome: SyncHomePageState;
  syncRoom: SyncRoomPageState;
  plan: PlanPageState;
  departures: DeparturesPageState;
  map: MapPageState;
  alerts: AlertsPageState;
  stations: StationsDirectoryPageState;
  stationDetail: StationDetailPageState;
}

export type PageStateKey = keyof PageStateMap;

interface StoredEntry<T> {
  updatedAtMs: number;
  data: T;
}

type StoredEnvelope = Partial<{ [K in PageStateKey]: StoredEntry<PageStateMap[K]> }>;

function resolveStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readEnvelope(storage: StorageLike | null): StoredEnvelope {
  if (!storage) return {};
  try {
    const raw = storage.getItem(STORAGE_KEYS.pageState);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as StoredEnvelope;
  } catch {
    return {};
  }
}

function sanitizePageSlice<K extends PageStateKey>(
  key: K,
  rawData: PageStateMap[K],
): PageStateMap[K] {
  if (key === "stations") {
    const { viewMode, selectedLineId, reversed } = rawData as StationsDirectoryPageState;
    return { viewMode, selectedLineId, reversed } as PageStateMap[K];
  }
  if (key === "syncHome") {
    const { mobileTab, startOrigin, startDest, moreOpen, nexusHint, padding, joinOrigin } =
      rawData as SyncHomePageState;
    return {
      mobileTab,
      startOrigin,
      startDest,
      moreOpen,
      nexusHint,
      padding,
      joinOrigin,
    } as PageStateMap[K];
  }
  if (key === "syncRoom") {
    const rawByCode = (rawData as SyncRoomPageState).byCode;
    const cleanedByCode: Record<string, SyncRoomJoinDraft> = {};
    if (rawByCode && typeof rawByCode === "object") {
      for (const [code, draft] of Object.entries(rawByCode)) {
        if (!draft || typeof draft !== "object") continue;
        cleanedByCode[code] = {
          joinOrigin: draft.joinOrigin ?? null,
          watchOnly: Boolean(draft.watchOnly),
        };
      }
    }
    return { byCode: cleanedByCode } as PageStateMap[K];
  }
  return rawData;
}

export function readPageSlice<K extends PageStateKey>(
  key: K,
  nowMs: number = Date.now(),
  storage?: StorageLike,
): PageStateMap[K] | null {
  const store = resolveStorage(storage);
  const env = readEnvelope(store);
  const entry = env[key];
  if (!entry || typeof entry !== "object") return null;
  if (typeof entry.updatedAtMs !== "number" || !Number.isFinite(entry.updatedAtMs)) return null;
  if (nowMs - entry.updatedAtMs > PAGE_STATE_TTL_MS) return null;
  if (entry.data === undefined || entry.data === null || typeof entry.data !== "object") {
    return null;
  }
  return sanitizePageSlice(key, entry.data);
}

export function writePageSlice<K extends PageStateKey>(
  key: K,
  data: PageStateMap[K],
  nowMs: number = Date.now(),
  storage?: StorageLike,
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    const sanitized = sanitizePageSlice(key, data);
    const env = readEnvelope(store);
    const next: StoredEnvelope = {};
    for (const [k, entry] of Object.entries(env) as Array<
      [PageStateKey, StoredEntry<PageStateMap[PageStateKey]> | undefined]
    >) {
      if (k === key || !entry) continue;
      if (
        typeof entry.updatedAtMs === "number" &&
        Number.isFinite(entry.updatedAtMs) &&
        nowMs - entry.updatedAtMs <= PAGE_STATE_TTL_MS
      ) {
        (next as Record<string, unknown>)[k] = entry;
      }
    }
    (next as Record<string, unknown>)[key] = { updatedAtMs: nowMs, data: sanitized };
    store.setItem(STORAGE_KEYS.pageState, JSON.stringify(next));
  } catch {
    // Ignore quota / private browsing errors.
  }
}

export interface StationsDirectoryTextDraft {
  query: string;
}

export interface SyncHomeTextDraft {
  startName: string;
  rawCode: string;
  joinName: string;
  mobileTab?: "start" | "join";
}

export interface SyncRoomTextDraft {
  byCode: Record<string, { joinName: string }>;
}

export interface TextDraftMap {
  stations: StationsDirectoryTextDraft;
  syncHome: SyncHomeTextDraft;
  syncRoom: SyncRoomTextDraft;
}

export type TextDraftKey = keyof TextDraftMap;

// Lives in module memory for the current SPA session: survives route switches, clears on full reload.
const spaTextDrafts: Partial<{ [K in TextDraftKey]: TextDraftMap[K] }> = {};

export function readTextDraft<K extends TextDraftKey>(key: K): TextDraftMap[K] | null {
  return (spaTextDrafts[key] as TextDraftMap[K] | undefined) ?? null;
}

export function writeTextDraft<K extends TextDraftKey>(key: K, data: TextDraftMap[K]): void {
  (spaTextDrafts as Record<string, unknown>)[key] = data;
}

export function clearTextDrafts(): void {
  for (const key of Object.keys(spaTextDrafts)) {
    delete (spaTextDrafts as Record<string, unknown>)[key];
  }
}

export const TEXT_DRAFT_BACKGROUND_RESET_MS = 60_000;

const textDraftResetListeners = new Set<() => void>();
let hiddenAtMs: number | null = null;
let detachResumeListeners: (() => void) | null = null;

export function isStandaloneDisplay(): boolean {
  if (typeof window === "undefined") return false;
  const navStandalone = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const mediaStandalone = window.matchMedia?.("(display-mode: standalone)")?.matches === true;
  return navStandalone || mediaStandalone;
}

export function shouldResetTextDraftsOnResume(params: {
  standalone: boolean;
  hiddenAtMs: number | null;
  resumedAtMs: number;
  thresholdMs?: number;
}): boolean {
  const threshold = params.thresholdMs ?? TEXT_DRAFT_BACKGROUND_RESET_MS;
  return (
    params.standalone &&
    params.hiddenAtMs !== null &&
    params.resumedAtMs - params.hiddenAtMs >= threshold
  );
}

export function handleStandaloneResume(params: {
  standalone: boolean;
  hiddenAtMs: number | null;
  resumedAtMs: number;
  thresholdMs?: number;
}): boolean {
  if (!shouldResetTextDraftsOnResume(params)) return false;
  clearTextDrafts();
  for (const listener of textDraftResetListeners) {
    listener();
  }
  return true;
}

function attachResumeListenersIfNeeded(): void {
  if (detachResumeListeners || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  const onHide = () => {
    if (hiddenAtMs === null) {
      hiddenAtMs = Date.now();
    }
  };
  const onResume = () => {
    const startHidden = hiddenAtMs;
    hiddenAtMs = null;
    handleStandaloneResume({
      standalone: isStandaloneDisplay(),
      hiddenAtMs: startHidden,
      resumedAtMs: Date.now(),
    });
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      onHide();
    } else if (document.visibilityState === "visible") {
      onResume();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onHide);
  window.addEventListener("pageshow", onResume);
  detachResumeListeners = () => {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("pageshow", onResume);
    detachResumeListeners = null;
  };
}

export function subscribeTextDraftReset(listener: () => void): () => void {
  textDraftResetListeners.add(listener);
  attachResumeListenersIfNeeded();
  return () => {
    textDraftResetListeners.delete(listener);
    if (textDraftResetListeners.size === 0 && detachResumeListeners) {
      detachResumeListeners();
    }
  };
}

export function clearPageState(storage?: StorageLike): void {
  clearTextDrafts();
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.removeItem(STORAGE_KEYS.pageState);
  } catch {
    // Ignore storage removal errors.
  }
}

export function resolveSyncHomeMobileTab(params: {
  hasActiveSync: boolean;
  savedMobileTab: "start" | "join" | null | undefined;
  draftMobileTab: "start" | "join" | null | undefined;
}): "start" | "join" {
  if (params.draftMobileTab === "start" || params.draftMobileTab === "join") {
    return params.draftMobileTab;
  }
  if (
    params.hasActiveSync &&
    (params.savedMobileTab === "start" || params.savedMobileTab === "join")
  ) {
    return params.savedMobileTab;
  }
  return "start";
}

export function resolvePlanInitialState(
  urlParams: {
    from: StationId | null;
    to: StationId | null;
    mode: "now" | "depart" | "arrive" | null;
    time: string | null;
  },
  saved: Partial<PlanPageState> | null,
  fallbackDateTime: { date: string; time: string },
): PlanPageState & { hasScheduledTimeOverride: boolean } {
  const hasExplicitStation = Boolean(urlParams.from || urlParams.to);
  const mode = urlParams.mode ?? saved?.mode ?? "now";

  const paramDate = urlParams.time?.split("T")[0];
  const paramClock = urlParams.time?.split("T")[1];
  const validParamDate = paramDate && /^\d{4}-\d{2}-\d{2}$/.test(paramDate) ? paramDate : null;
  const validParamClock = paramClock && /^\d{2}:\d{2}$/.test(paramClock) ? paramClock : null;

  const validSavedDate =
    saved?.dateInput && /^\d{4}-\d{2}-\d{2}$/.test(saved.dateInput) ? saved.dateInput : null;
  const validSavedClock =
    saved?.timeInput && /^\d{2}:\d{2}$/.test(saved.timeInput) ? saved.timeInput : null;

  const restoreScheduledSaved = mode !== "now" && !validParamDate && !validParamClock;
  const dateInput =
    validParamDate ?? (restoreScheduledSaved ? validSavedDate : null) ?? fallbackDateTime.date;
  const timeInput =
    validParamClock ?? (restoreScheduledSaved ? validSavedClock : null) ?? fallbackDateTime.time;

  const hasScheduledTimeOverride = Boolean(
    validParamDate ||
    validParamClock ||
    (restoreScheduledSaved && validSavedDate && validSavedClock),
  );

  const sameTripAsSaved = !hasExplicitStation && !urlParams.mode && !urlParams.time;

  return {
    fromStation: urlParams.from ?? saved?.fromStation ?? null,
    toStation: urlParams.to ?? saved?.toStation ?? null,
    mode,
    dateInput,
    timeInput,
    laterOffsetSec:
      sameTripAsSaved && typeof saved?.laterOffsetSec === "number" && saved.laterOffsetSec > 0
        ? saved.laterOffsetSec
        : 0,
    laterFromSec: sameTripAsSaved ? (saved?.laterFromSec ?? null) : null,
    mobileFormOpen: saved?.mobileFormOpen ?? false,
    hasScheduledTimeOverride,
  };
}

export function resolveAlertsInitialState(
  urlParams: {
    type: "gtfs-rt" | "elevator" | null;
    line: string | null;
    station: StationId | null;
  },
  saved: Partial<AlertsPageState> | null,
): AlertsPageState {
  return {
    sourceFilter: urlParams.type ?? saved?.sourceFilter ?? "all",
    lineFilter: urlParams.line ?? saved?.lineFilter ?? null,
    stationFilter: urlParams.station ?? saved?.stationFilter ?? null,
  };
}

export function resolveMapInitialState(
  urlParams: {
    line: string | null;
    train: string | null;
    station: StationId | null;
    follow: boolean;
  },
  saved: Partial<MapPageState> | null,
  clampDesktopWidth: (width: number) => number,
): MapPageState {
  const desktopWidth =
    typeof saved?.desktopWidth === "number" && Number.isFinite(saved.desktopWidth)
      ? clampDesktopWidth(saved.desktopWidth)
      : clampDesktopWidth(340);
  const selectedLineFilter = urlParams.line ?? saved?.selectedLineFilter ?? null;

  if (urlParams.train) {
    return {
      selectedLineFilter,
      selectedTripId: urlParams.train,
      selectedStationId: null,
      selectedDisruptionId: null,
      followedTripId: urlParams.follow ? urlParams.train : null,
      showList: saved?.showList ?? false,
      showAlarm: false,
      sheetSnap: "half",
      desktopCollapsed: saved?.desktopCollapsed ?? false,
      desktopWidth,
      viewport: null,
    };
  }

  if (urlParams.station) {
    return {
      selectedLineFilter,
      selectedTripId: null,
      selectedStationId: urlParams.station,
      selectedDisruptionId: null,
      followedTripId: null,
      showList: saved?.showList ?? false,
      showAlarm: false,
      sheetSnap: "half",
      desktopCollapsed: saved?.desktopCollapsed ?? false,
      desktopWidth,
      viewport: null,
    };
  }

  const validViewport =
    saved?.viewport &&
    Array.isArray(saved.viewport.center) &&
    saved.viewport.center.length === 2 &&
    saved.viewport.center.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    typeof saved.viewport.zoom === "number" &&
    Number.isFinite(saved.viewport.zoom)
      ? saved.viewport
      : null;

  return {
    selectedLineFilter,
    selectedTripId: saved?.selectedTripId ?? null,
    selectedStationId: saved?.selectedStationId ?? null,
    selectedDisruptionId: saved?.selectedDisruptionId ?? null,
    followedTripId: saved?.followedTripId ?? null,
    showList: saved?.showList ?? false,
    showAlarm: saved?.showAlarm ?? false,
    sheetSnap: saved?.sheetSnap ?? "peek",
    desktopCollapsed: saved?.desktopCollapsed ?? false,
    desktopWidth,
    viewport: validViewport,
  };
}

export function resolveDeparturesStation(
  savedStation: StationId | null | undefined,
  savedStations: readonly StationId[],
): StationId | null {
  if (savedStations.length === 0) return null;
  if (savedStation && savedStations.includes(savedStation)) return savedStation;
  return savedStations[0] ?? null;
}

export function resolveStationDetailSelection(
  saved: Partial<StationDetailEntry> | null | undefined,
  timetableGroups: readonly {
    dayType: "weekday" | "saturday" | "sunday";
    destinations: readonly { headsign: string; lineId: string }[];
  }[],
): StationDetailEntry {
  const defaultGroup = timetableGroups[0];
  const matchedGroup =
    (saved?.dayType ? timetableGroups.find((g) => g.dayType === saved.dayType) : undefined) ??
    defaultGroup;
  if (!matchedGroup) {
    return { dayType: "weekday", selectedDestKey: "" };
  }
  const destKey = (d: { headsign: string; lineId: string }) => `${d.headsign}::${d.lineId}`;
  const validDest = saved?.selectedDestKey
    ? matchedGroup.destinations.find((d) => destKey(d) === saved.selectedDestKey)
    : undefined;
  const fallbackDest = matchedGroup.destinations[0];
  return {
    dayType: matchedGroup.dayType,
    selectedDestKey: validDest ? destKey(validDest) : fallbackDest ? destKey(fallbackDest) : "",
  };
}
