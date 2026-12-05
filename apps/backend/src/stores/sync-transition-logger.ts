import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

import type { SyncSession, SyncSessionRider } from "./types";

export type SyncTransitionOp = "create" | "save" | "delete";

export interface SyncTransitionLogger {
  log(prev: SyncSession | null, next: SyncSession | null, op: SyncTransitionOp, nowMs: number): void;
  flush(): Promise<void>;
}

export class NoopSyncTransitionLogger implements SyncTransitionLogger {
  log(): void {
    // Intentionally empty (logging disabled or test mode).
  }

  async flush(): Promise<void> {
    // Intentionally empty.
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function redactSummary(
  rawSummary: string | null | undefined,
  prev: SyncSession | null,
  next: SyncSession | null,
  rememberedLabels?: ReadonlyMap<string, string>,
): string | null {
  if (!rawSummary) return null;
  const byId = new Map<string, string>(rememberedLabels);
  for (const r of [...(prev?.riders ?? []), ...(next?.riders ?? [])]) {
    if (r.label) {
      byId.set(r.label, r.id);
    }
  }
  const pairs = [...byId.entries()].sort((a, b) => b[0].length - a[0].length);
  let out = rawSummary;
  for (const [label, id] of pairs) {
    out = out.replace(new RegExp(escapeRegExp(label), "g"), id);
  }
  return out;
}

function summarizeRider(r: SyncSessionRider, session: SyncSession) {
  const riderPlan = session.itinerary?.riders.find((rp) => rp.riderId === r.id);
  return {
    id: r.id,
    origin: r.origin,
    progress: r.progress ?? "WAITING",
    activeLegIndex: r.activeLegIndex ?? 0,
    boardedTripId: r.boardedTripId ?? null,
    departedLegTripId: r.departedLegTripId ?? null,
    previousBoardedTripId: r.previousBoardedTripId ?? null,
    earliestDepartureSec: r.earliestDepartureSec,
    skippedTripId: r.skippedTripId ?? null,
    assumedMissedTripId: r.assumedMissedTripId ?? null,
    liveTrain: r.liveTrainStatus
      ? {
          tripId: r.liveTrainStatus.tripId,
          status: r.liveTrainStatus.status,
          nextStationId: r.liveTrainStatus.nextStationId,
          delaySec: r.liveTrainStatus.delaySec,
          stopIndex: r.liveTrainStatus.stopIndex,
        }
      : null,
    legs: (riderPlan?.legs ?? []).map((leg) => ({
      tripId: leg.tripId,
      originStationId: leg.originStationId,
      destinationStationId: leg.destinationStationId,
      departureSec: leg.departureSec,
      arrivalSec: leg.arrivalSec,
    })),
  };
}

function buildTransitionRecord(
  prev: SyncSession | null,
  next: SyncSession | null,
  op: SyncTransitionOp,
  nowMs: number,
  code: string,
  rememberedLabels?: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const ref = next ?? prev!;
  const rawSummary = next?.lastChangeSummary ?? null;
  const prevSummary = prev?.lastChangeSummary ?? null;
  return {
    ts: new Date(nowMs).toISOString(),
    nowMs,
    op,
    code,
    revision: ref.revision ?? 1,
    prevStatus: prev?.status ?? null,
    status: next?.status ?? null,
    snapshotVersion: ref.lastSnapshotVersion ?? 0,
    summary: redactSummary(rawSummary, prev, next, rememberedLabels),
    summaryChanged: rawSummary !== null && rawSummary !== prevSummary,
    destination: ref.destination ?? null,
    plan: ref.itinerary
      ? {
          kind: ref.itinerary.kind,
          meetStationId: ref.itinerary.meetStationId,
          sharedTripId: ref.itinerary.sharedTripId,
          meetTimeSec: ref.itinerary.meetTimeSec,
        }
      : null,
    ...(next?.lastBreakReasons?.length ? { breakReasons: next.lastBreakReasons } : {}),
    riders: ref.riders.map((r) => summarizeRider(r, ref)),
  };
}

/**
 * Appends anonymized Train Sync state transitions as per-room daily NDJSON files.
 * Never logs rider names (`label`) or rider auth tokens.
 */
export class FileSyncTransitionLogger implements SyncTransitionLogger {
  private readonly logDir: string;
  private readonly labelsByCode = new Map<string, Map<string, string>>();
  private dirCreated = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(logDir: string) {
    this.logDir = logDir;
  }

  log(prev: SyncSession | null, next: SyncSession | null, op: SyncTransitionOp, nowMs: number): void {
    if (
      op === "save" &&
      prev &&
      next &&
      prev.revision === next.revision &&
      prev.status === next.status
    ) {
      return;
    }
    const rawCode = next?.code ?? prev?.code;
    if (!rawCode) return;
    let codeLabels = this.labelsByCode.get(rawCode);
    if (!codeLabels) {
      codeLabels = new Map<string, string>();
      this.labelsByCode.set(rawCode, codeLabels);
    }
    for (const r of [...(prev?.riders ?? []), ...(next?.riders ?? [])]) {
      if (r.label) {
        codeLabels.set(r.label, r.id);
      }
    }
    const safeCode = rawCode.replace(/[^A-Z0-9_-]/gi, "") || "UNKNOWN";
    const datePrefix = new Date(nowMs).toISOString().slice(0, 10);
    const filePath = path.join(this.logDir, `${datePrefix}-${safeCode}.ndjson`);
    const line = `${JSON.stringify(buildTransitionRecord(prev, next, op, nowMs, rawCode, codeLabels))}\n`;
    if (op === "delete") {
      this.labelsByCode.delete(rawCode);
    }

    this.pending = this.pending.then(async () => {
      try {
        if (!this.dirCreated) {
          await mkdir(this.logDir, { recursive: true });
          this.dirCreated = true;
        }
        await appendFile(filePath, line, "utf8");
      } catch (err) {
        console.error("[SyncTransitionLogger] failed writing:", err);
      }
    });
  }

  flush(): Promise<void> {
    return this.pending;
  }
}
