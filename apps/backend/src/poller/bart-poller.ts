import type { BartStaticData } from "@tidebound/bart-math";

import type { BackendConfig } from "../config";
import type { FeedKind, PlannedAdvisoryKind, ServiceAlert, SnapshotStore } from "../stores/types";
import {
  parseAlertsProtobuf,
  parseLegacyElevatorsJson,
  parseLegacyEtdJson,
  parsePlannedAdvisoriesRss,
  parseTripUpdatesProtobuf,
} from "./parsers";
import type { RawFeedLogger } from "./raw-logger";

export interface BartPollerOptions {
  staticData: BartStaticData;
  snapshotStore: SnapshotStore;
  rawLogger: RawFeedLogger;
  config: BackendConfig;
  fetchFn?: typeof fetch;
  nowMs?: () => number;
  random?: () => number;
  requestTimeoutMs?: number;
}

const MAX_BACKOFF_MS = 120_000;

// bart.gov's planned-advisory RSS feeds change a few times a week; checking every 15 minutes
// is plenty and keeps load on BART's website low.
export const PLANNED_POLL_MS = 15 * 60_000;
export const PLANNED_ADVISORY_FEEDS: ReadonlyArray<{ kind: PlannedAdvisoryKind; url: string }> = [
  { kind: "service", url: "https://www.bart.gov/rss/news/planned-service-advisories.xml" },
  { kind: "elevator", url: "https://www.bart.gov/rss/news/planned-elevator-advisories.xml" },
  { kind: "escalator", url: "https://www.bart.gov/rss/news/planned-escalator-advisories.xml" },
];

/**
 * Compute jittered exponential backoff delay:
 * `min(maxMs, baseMs * 2^failures) * (0.8 + 0.4 * random)`.
 */
export function computeBackoffMs(
  baseMs: number,
  consecutiveFailures: number,
  maxMs: number = MAX_BACKOFF_MS,
  random: () => number = Math.random,
): number {
  const exp = Math.max(0, consecutiveFailures);
  const capped = Math.min(maxMs, baseMs * 2 ** exp);
  const jitterFactor = 0.8 + 0.4 * Math.max(0, Math.min(1, random()));
  return Math.round(capped * jitterFactor);
}

export class BartPoller {
  private readonly staticData: BartStaticData;
  private readonly snapshotStore: SnapshotStore;
  private readonly rawLogger: RawFeedLogger;
  private readonly config: BackendConfig;
  private readonly fetchFn: typeof fetch;
  private readonly nowMs: () => number;
  private readonly random: () => number;
  private readonly requestTimeoutMs: number;

  private gtfsRtAlerts: ServiceAlert[] = [];
  private elevatorAlerts: ServiceAlert[] = [];
  private plannedAttemptedAtMs: number | null = null;

  private running = false;
  private fastTimer: ReturnType<typeof setTimeout> | null = null;
  private slowTimer: ReturnType<typeof setTimeout> | null = null;
  private fastFailures = 0;
  private slowFailures = 0;

  constructor(options: BartPollerOptions) {
    this.staticData = options.staticData;
    this.snapshotStore = options.snapshotStore;
    this.rawLogger = options.rawLogger;
    this.config = options.config;
    this.fetchFn = options.fetchFn ?? fetch;
    this.nowMs = options.nowMs ?? Date.now;
    this.random = options.random ?? Math.random;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 8_000;
  }

  private async fetchBytes(url: string): Promise<Uint8Array> {
    const res = await this.fetchFn(url, {
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  private async fetchText(url: string): Promise<string> {
    const res = await this.fetchFn(url, {
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return res.text();
  }

  private recordError(feed: FeedKind, receivedAtMs: number, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.snapshotStore.update((cur) => ({
      ...cur,
      lastErrors: {
        ...cur.lastErrors,
        [feed]: { atMs: receivedAtMs, message },
      },
    }));
  }

  private clearError(
    lastErrors: Partial<Record<FeedKind, { atMs: number; message: string }>>,
    feed: FeedKind,
  ): Partial<Record<FeedKind, { atMs: number; message: string }>> {
    const copy = { ...lastErrors };
    delete copy[feed];
    return copy;
  }

  async pollTripUpdates(): Promise<boolean> {
    const receivedAtMs = this.nowMs();
    try {
      const bytes = await this.fetchBytes(this.config.tripUpdatesUrl);
      await this.rawLogger.append("tripUpdates", receivedAtMs, bytes);
      const overlay = parseTripUpdatesProtobuf(bytes, this.staticData, receivedAtMs);

      this.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        updatedAtMs: receivedAtMs,
        tripUpdatesUpdatedAtMs: receivedAtMs,
        overlay,
        lastErrors: this.clearError(cur.lastErrors, "tripUpdates"),
      }));
      return true;
    } catch (err) {
      this.recordError("tripUpdates", receivedAtMs, err);
      return false;
    }
  }

  async pollEtd(): Promise<boolean> {
    const receivedAtMs = this.nowMs();
    const url = `${this.config.legacyApiBaseUrl}/etd.aspx?cmd=etd&orig=ALL&key=${encodeURIComponent(this.config.bartApiKey)}&json=y`;
    try {
      const text = await this.fetchText(url);
      await this.rawLogger.append("etd", receivedAtMs, text);
      const parsedJson = JSON.parse(text) as unknown;
      const etdByStation = parseLegacyEtdJson(parsedJson);

      this.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        updatedAtMs: receivedAtMs,
        etdUpdatedAtMs: receivedAtMs,
        etdByStation,
        lastErrors: this.clearError(cur.lastErrors, "etd"),
      }));
      return true;
    } catch (err) {
      this.recordError("etd", receivedAtMs, err);
      return false;
    }
  }

  async pollAlerts(): Promise<boolean> {
    const receivedAtMs = this.nowMs();
    try {
      const bytes = await this.fetchBytes(this.config.alertsUrl);
      await this.rawLogger.append("alerts", receivedAtMs, bytes);
      this.gtfsRtAlerts = parseAlertsProtobuf(bytes, this.staticData);

      this.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        alertsUpdatedAtMs: receivedAtMs,
        alerts: [...this.gtfsRtAlerts, ...this.elevatorAlerts],
        lastErrors: this.clearError(cur.lastErrors, "alerts"),
      }));
      return true;
    } catch (err) {
      this.recordError("alerts", receivedAtMs, err);
      return false;
    }
  }

  async pollElevators(): Promise<boolean> {
    const receivedAtMs = this.nowMs();
    const url = `${this.config.legacyApiBaseUrl}/bsa.aspx?cmd=elev&key=${encodeURIComponent(this.config.bartApiKey)}&json=y`;
    try {
      const text = await this.fetchText(url);
      await this.rawLogger.append("elevators", receivedAtMs, text);
      const parsedJson = JSON.parse(text) as unknown;
      this.elevatorAlerts = parseLegacyElevatorsJson(parsedJson, this.staticData);

      this.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        alertsUpdatedAtMs: receivedAtMs,
        alerts: [...this.gtfsRtAlerts, ...this.elevatorAlerts],
        lastErrors: this.clearError(cur.lastErrors, "elevators"),
      }));
      return true;
    } catch (err) {
      this.recordError("elevators", receivedAtMs, err);
      return false;
    }
  }

  async pollPlanned(): Promise<boolean> {
    const receivedAtMs = this.nowMs();
    // Stamped on every attempt, so a failing feed is retried in 15 minutes, not every minute.
    this.plannedAttemptedAtMs = receivedAtMs;
    try {
      const texts = await Promise.all(PLANNED_ADVISORY_FEEDS.map((f) => this.fetchText(f.url)));
      await this.rawLogger.append("planned", receivedAtMs, texts.join("\n"));
      const planned = PLANNED_ADVISORY_FEEDS.flatMap((f, i) =>
        parsePlannedAdvisoriesRss(texts[i] ?? "", f.kind, receivedAtMs),
      );

      this.snapshotStore.update((cur) => ({
        ...cur,
        version: cur.version + 1,
        plannedAdvisories: planned,
        lastErrors: this.clearError(cur.lastErrors, "planned"),
      }));
      return true;
    } catch (err) {
      this.recordError("planned", receivedAtMs, err);
      return false;
    }
  }

  async pollFastOnce(): Promise<boolean> {
    const [tuOk, etdOk] = await Promise.all([this.pollTripUpdates(), this.pollEtd()]);
    return tuOk && etdOk;
  }

  async pollSlowOnce(): Promise<boolean> {
    const [alertsOk, elevOk] = await Promise.all([this.pollAlerts(), this.pollElevators()]);
    return alertsOk && elevOk;
  }

  private scheduleFast(): void {
    if (!this.running) return;
    const delayMs =
      this.fastFailures === 0
        ? this.config.fastPollMs
        : computeBackoffMs(this.config.fastPollMs, this.fastFailures, MAX_BACKOFF_MS, this.random);
    this.fastTimer = setTimeout(() => {
      void this.runFastCycle();
    }, delayMs);
    this.fastTimer.unref?.();
  }

  private scheduleSlow(): void {
    if (!this.running) return;
    const delayMs =
      this.slowFailures === 0
        ? this.config.slowPollMs
        : computeBackoffMs(this.config.slowPollMs, this.slowFailures, MAX_BACKOFF_MS, this.random);
    this.slowTimer = setTimeout(() => {
      void this.runSlowCycle();
    }, delayMs);
    this.slowTimer.unref?.();
  }

  private async runFastCycle(): Promise<void> {
    if (!this.running) return;
    const ok = await this.pollFastOnce();
    this.fastFailures = ok ? 0 : this.fastFailures + 1;
    this.scheduleFast();
  }

  private async runSlowCycle(): Promise<void> {
    if (!this.running) return;
    // Kept out of the slow cycle's success, so a bart.gov outage doesn't back off the alerts.
    if (
      this.plannedAttemptedAtMs === null ||
      this.nowMs() - this.plannedAttemptedAtMs >= PLANNED_POLL_MS
    ) {
      void this.pollPlanned();
    }
    const ok = await this.pollSlowOnce();
    this.slowFailures = ok ? 0 : this.slowFailures + 1;
    this.scheduleSlow();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.runFastCycle();
    void this.runSlowCycle();
  }

  stop(): void {
    this.running = false;
    if (this.fastTimer) {
      clearTimeout(this.fastTimer);
      this.fastTimer = null;
    }
    if (this.slowTimer) {
      clearTimeout(this.slowTimer);
      this.slowTimer = null;
    }
  }
}
