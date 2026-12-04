import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

import {
  deriveUpcomingStops,
  formatServiceTime,
  getTransitIndex,
  toServiceClock,
  type BartStaticData,
  type SyncBreakReason,
  type SyncItinerary,
} from "@tidebound/bart-math";
import type * as WebPushNs from "web-push";
import { z } from "zod";

import type { SnapshotStore, SyncSession } from "../stores/types";

const require = createRequire(import.meta.url);
const webpush = require("web-push") as typeof WebPushNs;

export const MAX_PUSH_ALARMS = 2_000;
export const MAX_PUSH_SYNC_WATCHERS = 2_000;
export const PUSH_ALARM_TTL_MS = 4 * 3600_000;
export const TEST_PUSH_WINDOW_MS = 5 * 60_000;
export const TEST_PUSH_MAX_PER_WINDOW = 5;

export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .trim()
    .url()
    .max(2048)
    .refine((u) => u.startsWith("https://"), "Push endpoint must use https"),
  keys: z.object({
    p256dh: z.string().trim().min(1).max(512),
    auth: z.string().trim().min(1).max(256),
  }),
});

export type PushSubscriptionData = z.infer<typeof pushSubscriptionSchema>;

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  kind: "stop-alarm" | "sync" | "test";
}

export interface PushSendOptions {
  TTL?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
}

export type PushSendFn = (
  subscription: PushSubscriptionData,
  payload: string,
  options: PushSendOptions,
) => Promise<void>;

export type PushSyncEvent =
  | {
      event: "PLANNED";
      code: string;
      session: SyncSession;
      itinerary: SyncItinerary | null;
    }
  | {
      event: "ADJUSTED";
      code: string;
      session: SyncSession;
      itinerary: SyncItinerary;
      planChanged: boolean;
      maxTimeShiftSec: number;
    }
  | {
      event: "BROKEN";
      code: string;
      session: SyncSession;
      itinerary: SyncItinerary | null;
      brokenItinerary: SyncItinerary;
      reasons: SyncBreakReason[];
    };

export interface RegisterAlarmInput {
  subscription: PushSubscriptionData;
  tripId: string;
  stationId: string;
  leadMinutes: 1 | 2 | 5;
  lineId?: string;
  headsign?: string;
  serviceDate?: string;
  arrivalSec?: number;
}

export class PushRateLimitError extends Error {
  constructor(message = "Too many test alerts for this device. Try again in a few minutes.") {
    super(message);
    this.name = "PushRateLimitError";
  }
}

export class PushCapacityError extends Error {
  constructor(message = "Too many active push registrations. Try again shortly.") {
    super(message);
    this.name = "PushCapacityError";
  }
}

interface AlarmRegistration {
  id: string;
  subscription: PushSubscriptionData;
  tripId: string;
  stationId: string;
  leadMinutes: 1 | 2 | 5;
  lineId: string;
  headsign: string;
  serviceDate: string;
  lastArrivalSec: number | null;
  lastMovedNotifiedSec: number | null;
  sawActiveTrip: boolean;
  createdAtMs: number;
  expiresAtMs: number;
}

interface SyncWatcherRegistration {
  code: string;
  riderId?: string;
  subscription: PushSubscriptionData;
  createdAtMs: number;
  expiresAtMs: number;
}

function formatClockTime12h(timeSec: number): string {
  const hhmm = formatServiceTime(timeSec);
  const [rawHour = "00", rawMin = "00"] = hhmm.split(":");
  const hour24 = Number(rawHour) % 24;
  const suffix = hour24 >= 12 ? "pm" : "am";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${rawMin} ${suffix}`;
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const status = (err as { statusCode?: unknown }).statusCode;
  return typeof status === "number" ? status : null;
}

function formatSyncBreakPushText(
  reasons: readonly SyncBreakReason[],
  stationNameFn: (id: string) => string,
  session: SyncSession,
  riderId?: string,
): string {
  const reason = reasons[0];
  if (!reason) return "A delay broke your planned connection.";
  const selfId = riderId ?? session.riders[0]?.id;
  const isSelf = selfId ? reason.riderId === selfId : false;
  const friend = session.riders.find((r) => r.id !== selfId);
  const trainSubject = isSelf
    ? "Your train"
    : friend?.label
      ? `${friend.label}'s train`
      : "Your friend's train";
  const riderSubject = isSelf ? "You" : friend?.label ? friend.label : "Your friend";
  const station = reason.stationId ? stationNameFn(reason.stationId) : "your transfer station";

  switch (reason.kind) {
    case "TRIP_CANCELED":
      return `${trainSubject} was canceled.`;
    case "STOP_SKIPPED":
      return `${trainSubject} will skip ${station}.`;
    case "MISSED_TRANSFER":
      return `Not enough time to change trains at ${station}.`;
    case "MISSED_MEET_TRAIN":
      return `${riderSubject} can't reach ${station} in time.`;
  }
}

export interface WebPushServiceOptions {
  staticData: BartStaticData;
  snapshotStore: SnapshotStore;
  nowMs?: () => number;
  enabled?: boolean;
  vapidPublicKey?: string | null;
  vapidPrivateKey?: string | null;
  vapidSubject?: string;
  sendFn?: PushSendFn;
  evalIntervalMs?: number;
}

export class WebPushService {
  private readonly staticData: BartStaticData;
  private readonly index: ReturnType<typeof getTransitIndex>;
  private readonly snapshotStore: SnapshotStore;
  private readonly nowMs: () => number;
  private readonly enabled: boolean;
  private readonly publicKey: string | null;
  private readonly sendFn: PushSendFn | null;
  private readonly evalIntervalMs: number;

  private readonly alarms = new Map<string, AlarmRegistration>();
  private readonly syncWatchers = new Map<string, Map<string, SyncWatcherRegistration>>();
  private readonly testWindows = new Map<string, number[]>();

  private unsubscribeSnapshot: (() => void) | null = null;
  private evalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: WebPushServiceOptions) {
    this.staticData = options.staticData;
    this.index = getTransitIndex(options.staticData);
    this.snapshotStore = options.snapshotStore;
    this.nowMs = options.nowMs ?? Date.now;
    this.enabled = options.enabled ?? true;
    this.evalIntervalMs = options.evalIntervalMs ?? 10_000;

    if (!this.enabled) {
      this.publicKey = null;
      this.sendFn = null;
      return;
    }

    const explicitPub = options.vapidPublicKey?.trim();
    const explicitPriv = options.vapidPrivateKey?.trim();
    const vapidKeys =
      explicitPub && explicitPriv
        ? { publicKey: explicitPub, privateKey: explicitPriv }
        : webpush.generateVAPIDKeys();
    const subject = options.vapidSubject?.trim() || "https://tidebound.org";

    this.publicKey = vapidKeys.publicKey;
    this.sendFn =
      options.sendFn ??
      (async (subscription, payload, pushOptions) => {
        await webpush.sendNotification(subscription, payload, {
          vapidDetails: {
            subject,
            publicKey: vapidKeys.publicKey,
            privateKey: vapidKeys.privateKey,
          },
          TTL: pushOptions.TTL,
          urgency: pushOptions.urgency,
        });
      });
  }

  isEnabled(): boolean {
    return this.enabled && this.publicKey !== null && this.sendFn !== null;
  }

  getPublicKey(): string | null {
    return this.publicKey;
  }

  start(): void {
    if (!this.isEnabled()) return;
    if (!this.unsubscribeSnapshot) {
      this.unsubscribeSnapshot = this.snapshotStore.subscribe(() => {
        void this.evaluateAlarms();
      });
    }
    if (!this.evalTimer) {
      this.evalTimer = setInterval(() => {
        void this.evaluateAlarms();
      }, this.evalIntervalMs);
      this.evalTimer.unref?.();
    }
  }

  stop(): void {
    this.unsubscribeSnapshot?.();
    this.unsubscribeSnapshot = null;
    if (this.evalTimer) {
      clearInterval(this.evalTimer);
      this.evalTimer = null;
    }
  }

  registerAlarm(input: RegisterAlarmInput): { id: string; expiresAtMs: number } {
    const now = this.nowMs();
    this.pruneExpired(now);

    for (const existing of this.alarms.values()) {
      if (
        existing.subscription.endpoint === input.subscription.endpoint &&
        existing.tripId === input.tripId
      ) {
        existing.subscription = input.subscription;
        existing.stationId = input.stationId;
        existing.leadMinutes = input.leadMinutes;
        existing.lineId = input.lineId ?? existing.lineId;
        existing.headsign = input.headsign ?? existing.headsign;
        existing.serviceDate = input.serviceDate ?? toServiceClock(new Date(now)).serviceDate;
        if (input.arrivalSec !== undefined) {
          existing.lastArrivalSec = input.arrivalSec;
          existing.lastMovedNotifiedSec = input.arrivalSec;
        }
        existing.expiresAtMs = now + PUSH_ALARM_TTL_MS;
        return { id: existing.id, expiresAtMs: existing.expiresAtMs };
      }
    }

    if (this.alarms.size >= MAX_PUSH_ALARMS) {
      throw new PushCapacityError();
    }

    const id = randomUUID();
    const expiresAtMs = now + PUSH_ALARM_TTL_MS;
    const serviceDate = input.serviceDate ?? toServiceClock(new Date(now)).serviceDate;
    this.alarms.set(id, {
      id,
      subscription: input.subscription,
      tripId: input.tripId,
      stationId: input.stationId,
      leadMinutes: input.leadMinutes,
      lineId: input.lineId ?? "",
      headsign: input.headsign ?? "destination",
      serviceDate,
      lastArrivalSec: input.arrivalSec ?? null,
      lastMovedNotifiedSec: input.arrivalSec ?? null,
      sawActiveTrip: false,
      createdAtMs: now,
      expiresAtMs,
    });
    return { id, expiresAtMs };
  }

  removeAlarmById(id: string): boolean {
    return this.alarms.delete(id);
  }

  removeAlarmByTrip(endpoint: string, tripId: string): boolean {
    let removed = false;
    for (const [id, reg] of this.alarms.entries()) {
      if (reg.subscription.endpoint === endpoint && reg.tripId === tripId) {
        this.alarms.delete(id);
        removed = true;
      }
    }
    return removed;
  }

  registerSyncWatcher(input: {
    code: string;
    riderId?: string;
    subscription: PushSubscriptionData;
    expiresAtMs: number;
  }): void {
    const now = this.nowMs();
    this.pruneExpired(now);
    const code = input.code.trim().toUpperCase();
    let byEndpoint = this.syncWatchers.get(code);
    if (!byEndpoint) {
      if (this.countSyncWatchers() >= MAX_PUSH_SYNC_WATCHERS) {
        throw new PushCapacityError();
      }
      byEndpoint = new Map();
      this.syncWatchers.set(code, byEndpoint);
    } else if (
      !byEndpoint.has(input.subscription.endpoint) &&
      this.countSyncWatchers() >= MAX_PUSH_SYNC_WATCHERS
    ) {
      throw new PushCapacityError();
    }

    byEndpoint.set(input.subscription.endpoint, {
      code,
      riderId: input.riderId,
      subscription: input.subscription,
      createdAtMs: now,
      expiresAtMs: input.expiresAtMs,
    });
  }

  removeSyncWatcher(code: string, endpoint: string): boolean {
    const normalized = code.trim().toUpperCase();
    const byEndpoint = this.syncWatchers.get(normalized);
    if (!byEndpoint) return false;
    const deleted = byEndpoint.delete(endpoint);
    if (byEndpoint.size === 0) {
      this.syncWatchers.delete(normalized);
    }
    return deleted;
  }

  async sendTestPush(subscription: PushSubscriptionData): Promise<void> {
    if (!this.isEnabled() || !this.sendFn) {
      throw new Error("Push notifications are disabled.");
    }
    const now = this.nowMs();
    const recent = (this.testWindows.get(subscription.endpoint) ?? []).filter(
      (ts) => now - ts < TEST_PUSH_WINDOW_MS,
    );
    if (recent.length >= TEST_PUSH_MAX_PER_WINDOW) {
      throw new PushRateLimitError();
    }
    recent.push(now);
    this.testWindows.set(subscription.endpoint, recent);

    await this.deliver(
      subscription,
      {
        title: "Tidebound notifications active",
        body: "Background stop alarms and Train Sync alerts are ready.",
        url: "/",
        tag: "tidebound-test",
        kind: "test",
      },
      { TTL: 60, urgency: "high" },
    );
  }

  async evaluateAlarms(): Promise<void> {
    if (!this.isEnabled() || this.alarms.size === 0) return;

    const now = this.nowMs();
    this.pruneExpired(now);
    const snapshot = this.snapshotStore.get();
    const clock = toServiceClock(new Date(now));
    const sends: Promise<void>[] = [];

    for (const reg of [...this.alarms.values()]) {
      if (reg.serviceDate < clock.serviceDate) {
        this.alarms.delete(reg.id);
        continue;
      }

      const stationName = this.index.stationById.get(reg.stationId)?.name ?? reg.stationId;
      const stops = deriveUpcomingStops(
        this.staticData,
        snapshot.overlay,
        reg.tripId,
        new Date(now),
      );
      const tripOverlay = snapshot.overlay.trips[reg.tripId];

      if (!stops || stops.length === 0) {
        if (reg.sawActiveTrip || tripOverlay?.canceled) {
          this.alarms.delete(reg.id);
          sends.push(
            this.deliverSafely(
              reg.subscription,
              {
                title: `Stop alarm canceled for ${stationName}`,
                body: "Train canceled or no longer active.",
                url: "/map",
                tag: `tidebound-alarm-${reg.tripId}`,
                kind: "stop-alarm",
              },
              { TTL: 120, urgency: "high" },
            ),
          );
        }
        continue;
      }

      reg.sawActiveTrip = true;
      const match = stops.find((s) => s.stationId === reg.stationId);
      if (!match) {
        this.alarms.delete(reg.id);
        continue;
      }

      if (match.skipped) {
        this.alarms.delete(reg.id);
        sends.push(
          this.deliverSafely(
            reg.subscription,
            {
              title: `Train skipping ${stationName}`,
              body: `Your train will skip ${stationName}.`,
              url: `/map?train=${encodeURIComponent(reg.tripId)}`,
              tag: `tidebound-alarm-${reg.tripId}`,
              kind: "stop-alarm",
            },
            { TTL: 120, urgency: "high" },
          ),
        );
        continue;
      }

      const alarmSec = match.arrivalSec - reg.leadMinutes * 60;
      if (alarmSec <= clock.timeSec) {
        this.alarms.delete(reg.id);
        sends.push(
          this.deliverSafely(
            reg.subscription,
            {
              title: `Get ready for ${stationName}`,
              body: `~${reg.leadMinutes} min before ${stationName} (toward ${reg.headsign})`,
              url: `/map?train=${encodeURIComponent(reg.tripId)}`,
              tag: `tidebound-alarm-${reg.tripId}`,
              kind: "stop-alarm",
            },
            { TTL: 120, urgency: "high" },
          ),
        );
        continue;
      }

      if (reg.lastArrivalSec === null) {
        reg.lastArrivalSec = match.arrivalSec;
        reg.lastMovedNotifiedSec = match.arrivalSec;
      } else {
        reg.lastArrivalSec = match.arrivalSec;
        if (
          reg.lastMovedNotifiedSec !== null &&
          Math.abs(match.arrivalSec - reg.lastMovedNotifiedSec) >= 180
        ) {
          reg.lastMovedNotifiedSec = match.arrivalSec;
          sends.push(
            this.deliverSafely(
              reg.subscription,
              {
                title: "Stop alarm shifted",
                body: `${stationName} alarm moved to ${formatClockTime12h(alarmSec)}.`,
                url: `/map?train=${encodeURIComponent(reg.tripId)}`,
                tag: `tidebound-alarm-${reg.tripId}`,
                kind: "stop-alarm",
              },
              { TTL: 180, urgency: "normal" },
            ),
          );
        }
      }
    }

    await Promise.all(sends);
  }

  async notifySyncEvent(evt: PushSyncEvent): Promise<void> {
    if (!this.isEnabled()) return;
    if (evt.event === "ADJUSTED" && !evt.planChanged && evt.maxTimeShiftSec < 60) {
      return;
    }

    const code = evt.code.trim().toUpperCase();
    const byEndpoint = this.syncWatchers.get(code);
    if (!byEndpoint || byEndpoint.size === 0) return;

    const now = this.nowMs();
    const stationNameFn = (id: string) => this.index.stationById.get(id)?.name ?? id;
    const sends: Promise<void>[] = [];

    for (const watcher of [...byEndpoint.values()]) {
      if (watcher.expiresAtMs <= now) {
        byEndpoint.delete(watcher.subscription.endpoint);
        continue;
      }

      const payload = this.buildSyncPayload(evt, watcher.riderId, stationNameFn);
      if (payload) {
        sends.push(
          this.deliverSafely(watcher.subscription, payload, { TTL: 180, urgency: "high" }),
        );
      }
    }

    if (byEndpoint.size === 0) {
      this.syncWatchers.delete(code);
    }

    await Promise.all(sends);
  }

  pruneExpired(now: number = this.nowMs()): void {
    for (const [id, reg] of this.alarms.entries()) {
      if (reg.expiresAtMs <= now) {
        this.alarms.delete(id);
      }
    }
    for (const [code, byEndpoint] of this.syncWatchers.entries()) {
      for (const [endpoint, watcher] of byEndpoint.entries()) {
        if (watcher.expiresAtMs <= now) {
          byEndpoint.delete(endpoint);
        }
      }
      if (byEndpoint.size === 0) {
        this.syncWatchers.delete(code);
      }
    }
    for (const [endpoint, timestamps] of this.testWindows.entries()) {
      const active = timestamps.filter((ts) => now - ts < TEST_PUSH_WINDOW_MS);
      if (active.length === 0) {
        this.testWindows.delete(endpoint);
      } else {
        this.testWindows.set(endpoint, active);
      }
    }
  }

  alarmCount(): number {
    return this.alarms.size;
  }

  syncWatcherCount(code?: string): number {
    if (code !== undefined) {
      return this.syncWatchers.get(code.trim().toUpperCase())?.size ?? 0;
    }
    return this.countSyncWatchers();
  }

  private countSyncWatchers(): number {
    let total = 0;
    for (const byEndpoint of this.syncWatchers.values()) {
      total += byEndpoint.size;
    }
    return total;
  }

  private deleteEndpoint(endpoint: string): void {
    for (const [id, reg] of this.alarms.entries()) {
      if (reg.subscription.endpoint === endpoint) {
        this.alarms.delete(id);
      }
    }
    for (const [code, byEndpoint] of this.syncWatchers.entries()) {
      byEndpoint.delete(endpoint);
      if (byEndpoint.size === 0) {
        this.syncWatchers.delete(code);
      }
    }
  }

  private buildSyncPayload(
    evt: PushSyncEvent,
    riderId: string | undefined,
    stationNameFn: (id: string) => string,
  ): PushNotificationPayload | null {
    const code = evt.code.trim().toUpperCase();
    const url = `/sync/${code}`;
    const tag = `tidebound-sync-${code}`;

    if (evt.event === "BROKEN") {
      const body = formatSyncBreakPushText(evt.reasons, stationNameFn, evt.session, riderId);
      return {
        title: "Train Sync plan broken",
        body,
        url,
        tag,
        kind: "sync",
      };
    }

    const itinerary = evt.itinerary;
    const localPlan =
      (riderId ? itinerary?.riders.find((r) => r.riderId === riderId) : undefined) ??
      itinerary?.riders[0];
    const firstLeg = localPlan?.legs[0];

    if (!itinerary || !localPlan || !firstLeg) {
      return {
        title: evt.event === "PLANNED" ? "Train Sync ready" : "Train Sync updated",
        body: "Tap to view your meeting plan.",
        url,
        tag,
        kind: "sync",
      };
    }

    const originName = stationNameFn(localPlan.origin);
    const meetName = stationNameFn(itinerary.meetStationId);
    const depTime = formatClockTime12h(localPlan.departureSec);

    if (evt.event === "PLANNED") {
      return {
        title: "Train Sync ready",
        body: `Board at ${originName} (${depTime}, Platform ${firstLeg.originPlatformCode}) to meet at ${meetName}.`,
        url,
        tag,
        kind: "sync",
      };
    }

    if (evt.planChanged) {
      const lineName = this.index.lineById.get(firstLeg.lineId)?.name ?? firstLeg.lineId;
      return {
        title: "New Train Sync train",
        body: `Board the ${depTime} ${lineName} train at ${originName}, Platform ${firstLeg.originPlatformCode}.`,
        url,
        tag,
        kind: "sync",
      };
    }

    return {
      title: "Train Sync updated",
      body: `Board at ${depTime} from ${originName} instead of ${formatClockTime12h(firstLeg.scheduledDepartureSec)}.`,
      url,
      tag,
      kind: "sync",
    };
  }

  private async deliver(
    subscription: PushSubscriptionData,
    payload: PushNotificationPayload,
    options: PushSendOptions,
  ): Promise<void> {
    if (!this.sendFn) return;
    try {
      await this.sendFn(subscription, JSON.stringify(payload), options);
    } catch (err) {
      const status = extractHttpStatus(err);
      if (status === 404 || status === 410) {
        this.deleteEndpoint(subscription.endpoint);
      }
      throw err;
    }
  }

  private async deliverSafely(
    subscription: PushSubscriptionData,
    payload: PushNotificationPayload,
    options: PushSendOptions,
  ): Promise<void> {
    try {
      await this.deliver(subscription, payload, options);
    } catch {
      // Errors (including 404/410 endpoint pruning) are handled without disrupting background loops.
    }
  }
}
