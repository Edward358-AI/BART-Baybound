import type { StationId } from "@tidebound/bart-data";
import type {
  RealtimeOverlay,
  SyncAvailabilityIssue,
  SyncBreakReason,
  SyncItinerary,
  SyncPadding,
} from "@tidebound/bart-math";

export type FeedKind = "tripUpdates" | "etd" | "alerts" | "elevators" | "planned";

export interface RawEtdEstimate {
  destinationStationId?: string;
  destinationName: string;
  minutes: number;
  isLeaving: boolean;
  platformCode: string;
  direction?: string;
  lineId?: string;
  hexColor?: string;
  length?: number;
  bikeFlag?: boolean;
  delaySec?: number;
}

export interface ServiceAlert {
  id: string;
  source: "gtfs-rt" | "elevator";
  header: string;
  description: string;
  cause?: string;
  effect?: string;
  url?: string;
  activePeriods: Array<{ startEpochSec?: number; endEpochSec?: number }>;
  affectedLineIds: string[];
  affectedStationIds: string[];
}

export type PlannedAdvisoryKind = "service" | "elevator" | "escalator";

/** Upcoming work from bart.gov's planned-advisory RSS feeds. BART gives no structured dates. */
export interface PlannedAdvisory {
  id: string;
  kind: PlannedAdvisoryKind;
  title: string;
  /** Always an https://www.bart.gov/ page. */
  url: string;
  /** The day BART posted it, `YYYY-MM-DD`, when the feed's date parses. */
  publishedDate: string | null;
}

export interface FeedError {
  atMs: number;
  message: string;
}

export interface RealtimeSnapshot {
  version: number;
  updatedAtMs: number | null;
  tripUpdatesUpdatedAtMs: number | null;
  etdUpdatedAtMs: number | null;
  alertsUpdatedAtMs: number | null;
  overlay: RealtimeOverlay;
  etdByStation: Record<string, RawEtdEstimate[]>;
  alerts: ServiceAlert[];
  plannedAdvisories: PlannedAdvisory[];
  lastErrors: Partial<Record<FeedKind, FeedError>>;
}

export interface SnapshotMeta {
  version: number;
  updatedAtMs: number | null;
  ageMs: number | null;
  stale: boolean;
}

export interface SnapshotStore {
  get(): RealtimeSnapshot;
  update(fn: (current: RealtimeSnapshot) => RealtimeSnapshot): RealtimeSnapshot;
  subscribe(listener: (snapshot: RealtimeSnapshot) => void): () => void;
}

export interface SyncSessionRider {
  id: string;
  label: string;
  origin: StationId;
  earliestDepartureSec?: number;
  joinedAtMs: number;
}

export interface SyncDestinationRequest {
  id: string;
  riderId: string;
  riderLabel: string;
  destination: StationId | null;
  createdAtMs: number;
  impactSummary: string;
  compatible: boolean;
}

export type SyncSessionStatus = "WAITING" | "SYNC_OK" | "ADJUSTED" | "BROKEN" | "NO_SERVICE";

export interface SyncSession {
  code: string;
  createdAtMs: number;
  updatedAtMs: number;
  expiresAtMs: number;
  hostRiderId: string;
  isLocked: boolean;
  revision: number;
  nextRiderSeq?: number;
  lastChangeSummary?: string | null;
  pendingRequests?: SyncDestinationRequest[];
  riders: SyncSessionRider[];
  destination?: StationId;
  nexusHint?: StationId;
  padding: SyncPadding;
  status: SyncSessionStatus;
  itinerary: SyncItinerary | null;
  brokenReplacementItinerary?: SyncItinerary | null;
  lastSnapshotVersion: number;
  lastBreakReasons: SyncBreakReason[];
  unplannableReason?: SyncAvailabilityIssue | null;
}

export interface SessionStore {
  create(session: SyncSession): SyncSession;
  get(code: string, nowMs?: number): SyncSession | null;
  save(session: SyncSession): SyncSession;
  delete(code: string): boolean;
  listActive(nowMs?: number): SyncSession[];
  pruneExpired(nowMs?: number): number;
  setRiderToken(code: string, riderId: string, token: string): void;
  deleteRiderToken(code: string, riderId: string): void;
  getRiderIdByToken(code: string, token: string): string | null;
  flush?(): void;
}
