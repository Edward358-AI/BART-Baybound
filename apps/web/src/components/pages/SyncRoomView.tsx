"use client";

import type { StationId } from "@tidebound/bart-data";
import {
  BOARDING_LEAD_SEC,
  READY_TOGGLE_COOLDOWN_MS,
  toServiceClock,
  type SyncCarPosition,
  type SyncPadding,
  type SyncPriority,
} from "@tidebound/bart-math";
import { ERROR_COPY } from "@tidebound/bart-ui";
import { X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { MergeDiagram } from "@/components/transit/MergeDiagram";
import {
  RiderList,
  ShareCard,
  SyncAvailabilityNotice,
  SyncCountdown,
  SyncRoomPreviewCard,
  SyncStatusBanner,
} from "@/components/transit/SyncComponents";
import { Button, IconButton } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChip";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { StationPicker } from "@/components/ui/StationPicker";
import { TextInput } from "@/components/ui/TextInput";
import {
  ApiError,
  cancelSyncChangeRequest,
  createSyncChangeRequest,
  createSyncSession,
  endSyncSession,
  getSyncSession,
  isOfflineError,
  joinSyncSession,
  nudgeSyncRider,
  planSyncSession,
  removeSyncRider,
  resolveSyncChangeRequest,
  submitSyncRiderProgress,
  transferSyncHost,
  updateSyncRider,
  updateSyncSession,
  type SyncRiderProgressAction,
} from "@/lib/api";
import { getStationName, stationById } from "@/lib/bart-static";
import { formatClockTime, formatShareCode } from "@/lib/format";
import { useLiveData } from "@/lib/live-data";
import {
  MOCK_NOW_SEC,
  MOCK_SYNC_SESSIONS,
  SAMPLE_DATA_ONLY,
  SYNC_PREVIEW_LINKS,
} from "@/lib/mock-data";
import {
  clearStoredSyncSession,
  readStoredSyncSession,
  writeStoredSyncSession,
} from "@/lib/offline-store";
import { readSpaSlice, subscribeSpaStateReset, writeSpaSlice } from "@/lib/page-state";
import { useClockNowMs, usePreferences } from "@/lib/preferences";
import { getRealtimeSocket, subscribeSyncSession } from "@/lib/realtime";
import { detectPushEnvironment, registerSyncPush, unregisterSyncPush } from "@/lib/push";
import { canShowMissedStop, diffItineraryFields, pickLocalRiderPlan } from "@/lib/sync-perspective";
import {
  enqueueSyncProgress,
  flushSyncProgressQueue,
  removeSyncProgressEntry,
} from "@/lib/sync-progress-queue";
import {
  clearStoredRiderCredentials,
  readStoredRiderId,
  readStoredRiderToken,
  writeStoredRiderCredentials,
} from "@/lib/sync-storage";
import {
  clearSyncAlertOverrides,
  readSyncAlertOverrides,
  resolveEffectiveSyncCategories,
} from "@/lib/upcoming-alerts";
import type { SyncSession } from "@/lib/types";
import { useSyncAvailabilityCheck } from "@/lib/use-sync-check";

import styles from "./SyncRoomView.module.css";

const NEXUS_CHANGE_COOLDOWN_MS = 30_000;

const BUFFER_PRESETS: ReadonlyArray<{ label: string; minMinutes: number; maxMinutes: number }> = [
  { label: "Tight · 2–5m", minMinutes: 2, maxMinutes: 5 },
  { label: "Default · 5–8m", minMinutes: 5, maxMinutes: 8 },
  { label: "Relaxed · 5–15m", minMinutes: 5, maxMinutes: 15 },
  { label: "Flexible · 0–20m", minMinutes: 0, maxMinutes: 20 },
];

function encodeCarPosition(car: SyncCarPosition | null | undefined): string {
  if (!car) return "";
  return car.mode === "zone" ? `zone:${car.value}` : `car:${car.car}`;
}

function decodeCarPosition(value: string, totalCars: number | null): SyncCarPosition | null {
  if (value === "zone:front" || value === "zone:middle" || value === "zone:back") {
    return { mode: "zone", value: value.slice(5) as "front" | "middle" | "back" };
  }
  if (value.startsWith("car:") && totalCars) {
    const car = Number(value.slice(4));
    if (Number.isInteger(car) && car >= 1 && car <= totalCars) {
      return { mode: "car", car, totalCars };
    }
  }
  return null;
}

function mergeByRevision(cur: SyncSession | null, next: SyncSession): SyncSession {
  if (cur && cur.code === next.code && next.revision < cur.revision) {
    return cur;
  }
  return next;
}

export function SyncRoomView({ code }: { code: string }) {
  const router = useRouter();
  const carSelectId = useId();
  const { hydrated, notificationPrefs, showToast, setActiveSync, clearActiveSync } =
    usePreferences();
  const { reportSnapshot, offline, setOffline } = useLiveData();
  const [coarseNowMs, setCoarseNowMs] = useState(() =>
    typeof window !== "undefined" ? Date.now() : 0,
  );
  const [socketDisconnected, setSocketDisconnected] = useState(false);

  const normalized = code.trim().toUpperCase();
  const initialSession = SAMPLE_DATA_ONLY ? (MOCK_SYNC_SESSIONS[normalized] ?? null) : null;

  const [session, setSession] = useState<SyncSession | null>(initialSession);
  const sessionRef = useRef<SyncSession | null>(initialSession);
  sessionRef.current = session;
  const [loading, setLoading] = useState(!SAMPLE_DATA_ONLY);
  const [myRiderId, setMyRiderId] = useState<string | null>(null);
  const [myRiderToken, setMyRiderToken] = useState<string | null>(null);
  const myRiderIdRef = useRef<string | null>(null);
  myRiderIdRef.current = myRiderId;
  const myRiderTokenRef = useRef<string | null>(null);
  myRiderTokenRef.current = myRiderToken;
  const [triggerKey, setTriggerKey] = useState(0);
  const [terminatedMessage, setTerminatedMessage] = useState<string | null>(null);
  const [expiredRoom, setExpiredRoom] = useState(false);
  const [progressBusy, setProgressBusy] = useState(false);
  const [nudgeBusyRiderId, setNudgeBusyRiderId] = useState<string | null>(null);
  const [incomingNudgeFrom, setIncomingNudgeFrom] = useState<string | null>(null);
  const lastTransferPromptRef = useRef<string | null>(null);
  const [readyBusy, setReadyBusy] = useState(false);
  const [carBusy, setCarBusy] = useState(false);
  const [returnBusy, setReturnBusy] = useState(false);

  // Join form for non-riders (supports joining 2..5 rider rooms in progress unless locked/full)
  const [joinOrigin, setJoinOrigin] = useState<StationId | null>(null);
  const [joinName, setJoinName] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [isParticipant, setIsParticipant] = useState(SAMPLE_DATA_ONLY);
  const [watchOnly, setWatchOnly] = useState(false);
  const [roomDraftRestored, setRoomDraftRestored] = useState(false);

  useEffect(() => {
    if (!roomDraftRestored || SAMPLE_DATA_ONLY || !normalized) return;
    const prev = readSpaSlice("syncRoom")?.byCode ?? {};
    writeSpaSlice("syncRoom", {
      byCode: {
        ...prev,
        [normalized]: { joinOrigin, joinName, watchOnly },
      },
    });
  }, [joinName, joinOrigin, normalized, roomDraftRestored, watchOnly]);

  useEffect(
    () =>
      subscribeSpaStateReset(() => {
        setJoinOrigin(null);
        setJoinName("");
        setWatchOnly(false);
      }),
    [],
  );

  // Inline self-edit & host/rider controls (Slice B)
  const [editingSelf, setEditingSelf] = useState(false);
  const [editOrigin, setEditOrigin] = useState<StationId | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [actionBusyRiderId, setActionBusyRiderId] = useState<string | null>(null);
  const [hostControlsOpen, setHostControlsOpen] = useState(false);
  const [hostDestInput, setHostDestInput] = useState<StationId | null>(null);
  const [nexusControlsOpen, setNexusControlsOpen] = useState(false);
  const [hostNexusInput, setHostNexusInput] = useState<StationId | null>(null);
  const [hostBusy, setHostBusy] = useState(false);
  const [bufferModalOpen, setBufferModalOpen] = useState(false);
  const [bufferMinInput, setBufferMinInput] = useState("5");
  const [bufferMaxInput, setBufferMaxInput] = useState("8");
  const [bufferError, setBufferError] = useState<string | null>(null);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [roomSettingsOpen, setRoomSettingsOpen] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestDest, setSuggestDest] = useState<StationId | null>(null);
  const [suggestBusy, setSuggestBusy] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);

  const isRecognizedRider = Boolean(
    session && myRiderId && session.riders.some((r) => r.id === myRiderId),
  );

  const commitSessionResponse = (
    res: { session: SyncSession; snapshot: Parameters<typeof reportSnapshot>[0] },
    opts?: { diffFields?: boolean; trigger?: boolean },
  ) => {
    reportSnapshot(res.snapshot);
    setSession((cur) => {
      const base = mergeByRevision(cur, res.session);
      const next =
        opts?.diffFields && base === res.session
          ? {
              ...res.session,
              changedFields: diffItineraryFields(
                cur?.itinerary,
                res.session.itinerary,
                myRiderIdRef.current,
              ),
            }
          : base;
      sessionRef.current = next;
      writeStoredSyncSession(next);
      return next;
    });
    if (opts?.trigger) {
      setTriggerKey((k) => k + 1);
    }
  };

  useEffect(() => {
    if (SAMPLE_DATA_ONLY) return;
    setCoarseNowMs(Date.now());
    const timer = window.setInterval(() => setCoarseNowMs(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (SAMPLE_DATA_ONLY || !hydrated || !isRecognizedRider || !session?.code) return;
    if (
      !notificationPrefs.enabled ||
      (!notificationPrefs.syncCritical && !notificationPrefs.syncUpdates)
    ) {
      return;
    }
    const env = detectPushEnvironment();
    if (
      env === "supported" &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      const effective = resolveEffectiveSyncCategories(
        notificationPrefs,
        readSyncAlertOverrides(normalized),
      );
      if (effective.critical || effective.updates || effective.boarding || effective.transfer) {
        void registerSyncPush(normalized, myRiderId, {
          requestPermission: false,
          syncCategories: effective,
        });
      }
    }
  }, [
    hydrated,
    isRecognizedRider,
    myRiderId,
    normalized,
    notificationPrefs.enabled,
    notificationPrefs.syncCritical,
    notificationPrefs.syncUpdates,
    session?.code,
  ]);

  useEffect(() => {
    if (SAMPLE_DATA_ONLY) {
      setSession(MOCK_SYNC_SESSIONS[normalized] ?? null);
      setLoading(false);
      setIsParticipant(true);
      setTriggerKey((k) => k + 1);
      return;
    }

    const storedRider = readStoredRiderId(normalized);
    const storedToken = readStoredRiderToken(normalized);
    const cached = readStoredSyncSession(normalized);
    const hasFreshCache = Boolean(cached && cached.expiresAtMs > Date.now());
    const savedDraft = readSpaSlice("syncRoom")?.byCode?.[normalized];
    setJoinOrigin(
      savedDraft?.joinOrigin && stationById.has(savedDraft.joinOrigin)
        ? savedDraft.joinOrigin
        : null,
    );
    setJoinName(typeof savedDraft?.joinName === "string" ? savedDraft.joinName : "");
    setWatchOnly(Boolean(savedDraft?.watchOnly));
    setRoomDraftRestored(true);
    setEditingSelf(false);
    setHostControlsOpen(false);
    setNexusControlsOpen(false);
    setBufferModalOpen(false);
    setConfirmEndOpen(false);
    setRoomSettingsOpen(false);
    setSuggestOpen(false);
    setIncomingNudgeFrom(null);
    setMyRiderId(storedRider);
    setMyRiderToken(storedToken);
    myRiderIdRef.current = storedRider;
    myRiderTokenRef.current = storedToken;
    if (hasFreshCache && cached) {
      sessionRef.current = cached;
      setSession(cached);
      setIsParticipant(Boolean(storedRider && cached.riders.some((r) => r.id === storedRider)));
      setLoading(false);
    } else {
      sessionRef.current = null;
      setSession(null);
      setLoading(true);
    }
    setJoinError(null);
    setTerminatedMessage(null);
    setExpiredRoom(false);

    let replaying = false;
    const replayOfflineQueue = () => {
      const token = myRiderTokenRef.current;
      if (!token || replaying) return;
      replaying = true;
      void flushSyncProgressQueue(normalized, async (entry) => {
        try {
          const res = await submitSyncRiderProgress(entry.code, entry.riderId, token, {
            action: entry.action,
            tripId: entry.tripId,
          });
          reportSnapshot(res.snapshot);
          setSession((cur) => {
            const next = mergeByRevision(cur, res.session);
            sessionRef.current = next;
            writeStoredSyncSession(next);
            return next;
          });
          return "sent";
        } catch (err) {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
            return "drop";
          }
          return "retry";
        }
      })
        .then((count) => {
          if (count > 0) {
            showToast("Synced queued check-in");
          }
        })
        .finally(() => {
          replaying = false;
        });
    };

    let cancelled = false;
    const controller = new AbortController();

    void getSyncSession(normalized, { signal: controller.signal })
      .then((res) => {
        if (cancelled) return;
        const curSession = sessionRef.current;
        if (
          curSession &&
          curSession.code === res.session.code &&
          res.session.revision < curSession.revision
        ) {
          setLoading(false);
          return;
        }
        reportSnapshot(res.snapshot);
        setSession((cur) => {
          const next = mergeByRevision(cur, res.session);
          sessionRef.current = next;
          writeStoredSyncSession(next);
          return next;
        });
        const activeRiderId = myRiderIdRef.current;
        const recognized = Boolean(
          activeRiderId && res.session.riders.some((r) => r.id === activeRiderId),
        );
        if (recognized) {
          setActiveSync(res.session.code, res.session.expiresAtMs);
          replayOfflineQueue();
        } else if (activeRiderId) {
          clearActiveSync(normalized);
          clearStoredRiderCredentials(normalized);
          setMyRiderId(null);
          setMyRiderToken(null);
          myRiderIdRef.current = null;
          myRiderTokenRef.current = null;
        }
        setIsParticipant(recognized);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          const hadLocalRoom = Boolean(myRiderIdRef.current || readStoredSyncSession(normalized));
          clearActiveSync(normalized);
          clearStoredRiderCredentials(normalized);
          clearStoredSyncSession(normalized);
          sessionRef.current = null;
          setExpiredRoom(hadLocalRoom);
          setSession(null);
          setLoading(false);
          return;
        }
        setOffline(true);
        const cached = readStoredSyncSession(normalized);
        if (cached) {
          sessionRef.current = cached;
          setSession(cached);
          const activeRiderId = myRiderIdRef.current;
          const recognized = Boolean(
            activeRiderId && cached.riders.some((r) => r.id === activeRiderId),
          );
          setIsParticipant(recognized);
        } else {
          sessionRef.current = null;
          setSession(null);
        }
        setLoading(false);
      });

    const socket = getRealtimeSocket();
    const onDisconnect = () => setSocketDisconnected(true);
    const onConnect = () => {
      setSocketDisconnected(false);
      replayOfflineQueue();
    };
    socket?.on("disconnect", onDisconnect);
    socket?.on("connect_error", onDisconnect);
    socket?.on("connect", onConnect);
    if (typeof window !== "undefined") {
      window.addEventListener("online", replayOfflineQueue);
    }

    const unsub = subscribeSyncSession(normalized, {
      onState: (payload) => {
        if (cancelled) return;
        setSocketDisconnected(false);
        reportSnapshot(payload.snapshot);
        setSession((cur) => {
          const next = mergeByRevision(cur, payload.session);
          sessionRef.current = next;
          writeStoredSyncSession(next);
          return next;
        });
        const activeRiderId = myRiderIdRef.current;
        if (activeRiderId && !payload.session.riders.some((r) => r.id === activeRiderId)) {
          clearActiveSync(normalized);
          clearStoredRiderCredentials(normalized);
          setMyRiderId(null);
          setMyRiderToken(null);
          myRiderIdRef.current = null;
          myRiderTokenRef.current = null;
          setIsParticipant(false);
        }
        setLoading(false);
      },
      onUpdate: (payload) => {
        if (cancelled) return;
        setSocketDisconnected(false);
        reportSnapshot(payload.snapshot);

        if (payload.event === "ROOM_ENDED") {
          clearActiveSync(normalized);
          clearStoredRiderCredentials(normalized);
          clearStoredSyncSession(normalized);
          sessionRef.current = null;
          setSession(null);
          setTerminatedMessage(payload.changeSummary ?? "This sync was ended by the host.");
          return;
        }

        if (
          payload.event === "RIDER_KICKED" &&
          payload.kickedRiderId &&
          payload.kickedRiderId === myRiderIdRef.current
        ) {
          clearActiveSync(normalized);
          clearStoredRiderCredentials(normalized);
          clearStoredSyncSession(normalized);
          myRiderIdRef.current = null;
          myRiderTokenRef.current = null;
          setMyRiderId(null);
          setMyRiderToken(null);
          setIsParticipant(false);
          setTerminatedMessage(
            payload.kickedByLabel
              ? `You were removed from this sync by ${payload.kickedByLabel}.`
              : "You were removed from this sync.",
          );
          return;
        }

        // DESIGN.md §10.8: quiet ADJUSTED suppression under 60s when the plan itself didn't change.
        if (
          payload.event === "ADJUSTED" &&
          !payload.planChanged &&
          (payload.maxTimeShiftSec ?? 0) < 60
        ) {
          setSession((cur) => {
            if (!cur || cur.code !== payload.session.code) return payload.session;
            if (payload.session.revision < cur.revision) return cur;
            const next = {
              ...payload.session,
              status: cur.status,
              planChanged: cur.planChanged,
              itinerary: payload.itinerary ?? payload.session.itinerary,
              changedFields: cur.changedFields,
            };
            sessionRef.current = next;
            writeStoredSyncSession(next);
            return next;
          });
          return;
        }

        if (payload.event === "BROKEN") {
          setSession((cur) => {
            if (
              cur &&
              cur.code === payload.session.code &&
              payload.session.revision < cur.revision
            ) {
              return cur;
            }
            const next = {
              ...payload.session,
              itinerary: payload.brokenItinerary ?? cur?.itinerary ?? null,
              brokenReplacementItinerary: payload.itinerary ?? null,
              lastBreakReasons: payload.reasons ?? payload.session.lastBreakReasons,
            };
            sessionRef.current = next;
            writeStoredSyncSession(next);
            return next;
          });
          setTriggerKey((k) => k + 1);
          return;
        }

        setSession((cur) => {
          if (cur && cur.code === payload.session.code && payload.session.revision < cur.revision) {
            return cur;
          }
          const changedFields = diffItineraryFields(
            cur?.code === payload.session.code ? cur.itinerary : undefined,
            payload.itinerary,
            myRiderIdRef.current,
          );
          const next = {
            ...payload.session,
            planChanged:
              payload.planChanged ??
              (payload.session.status === "ADJUSTED" ? cur?.planChanged : undefined),
            maxTimeShiftSec: payload.maxTimeShiftSec,
            changedFields,
          };
          sessionRef.current = next;
          writeStoredSyncSession(next);
          return next;
        });
        if (payload.nudgedRiderId && payload.nudgedRiderId === myRiderIdRef.current) {
          setIncomingNudgeFrom(payload.nudgedByLabel ?? "Host");
        }
        setTriggerKey((k) => k + 1);
      },
      onError: () => {
        if (cancelled) return;
        const hadLocalRoom = Boolean(myRiderIdRef.current || readStoredSyncSession(normalized));
        clearActiveSync(normalized);
        clearStoredRiderCredentials(normalized);
        clearStoredSyncSession(normalized);
        sessionRef.current = null;
        setExpiredRoom(hadLocalRoom);
        setSession(null);
        setLoading(false);
      },
    });

    return () => {
      cancelled = true;
      controller.abort();
      socket?.off("disconnect", onDisconnect);
      socket?.off("connect_error", onDisconnect);
      socket?.off("connect", onConnect);
      if (typeof window !== "undefined") {
        window.removeEventListener("online", replayOfflineQueue);
      }
      unsub();
    };
  }, [clearActiveSync, normalized, reportSnapshot, setActiveSync, setOffline, showToast]);

  const activeItinerary = useMemo(
    () =>
      session?.status === "BROKEN" && session.brokenReplacementItinerary
        ? session.brokenReplacementItinerary
        : (session?.itinerary ?? null),
    [session],
  );

  const myRider = useMemo(
    () => (myRiderId ? (session?.riders.find((r) => r.id === myRiderId) ?? null) : null),
    [myRiderId, session],
  );

  const localRiderPlan = useMemo(
    () => pickLocalRiderPlan(activeItinerary, myRiderId),
    [activeItinerary, myRiderId],
  );

  const nowSec = useMemo(
    () =>
      SAMPLE_DATA_ONLY
        ? MOCK_NOW_SEC
        : coarseNowMs > 0
          ? toServiceClock(new Date(coarseNowMs)).timeSec
          : null,
    [coarseNowMs],
  );

  const displayRider = useMemo(
    () => localRiderPlan ?? activeItinerary?.riders[0] ?? null,
    [activeItinerary, localRiderPlan],
  );

  const displayLegIdx = useMemo(
    () =>
      localRiderPlan
        ? Math.min(
            Math.max(0, myRider?.activeLegIndex ?? 0),
            Math.max(0, (displayRider?.legs.length ?? 1) - 1),
          )
        : 0,
    [displayRider, localRiderPlan, myRider?.activeLegIndex],
  );

  const activeLeg = useMemo(() => {
    const legs = displayRider?.legs ?? [];
    if (legs.length === 0) return undefined;
    return legs[displayLegIdx] ?? legs[0];
  }, [displayLegIdx, displayRider]);

  const boardInMinutes = useMemo(() => {
    if (!displayRider || nowSec === null) return null;
    const depSec = activeLeg?.departureSec ?? displayRider.departureSec;
    return Math.max(1, Math.round((depSec - nowSec) / 60));
  }, [activeLeg, displayRider, nowSec]);

  const countdownState = useMemo(() => {
    if (!session || session.status === "WAITING") return null;
    if (session.status === "COMPLETED" && !myRider) return null;
    if (!displayRider || !activeLeg) {
      if (myRider?.progress === "ARRIVED" || myRider?.progress === "LIKELY_ARRIVED") {
        return {
          headlineOverride: "Arrived",
          subtitle: getStationName(
            session.destination ??
              activeItinerary?.destination ??
              activeItinerary?.meetStationId ??
              myRider.origin,
          ),
          titleText: "Arrived",
        };
      }
      return null;
    }

    const progress = myRider?.progress;
    const legs = displayRider.legs;
    const hasMoreLegs = displayLegIdx < legs.length - 1;

    if (progress === "BOARDED") {
      const etaMin =
        nowSec !== null ? Math.max(1, Math.round((activeLeg.arrivalSec - nowSec) / 60)) : null;
      if (hasMoreLegs) {
        const nextLeg = legs[displayLegIdx + 1];
        const subtitle = `Get off at ${getStationName(activeLeg.destinationStationId)}${
          nextLeg?.originPlatformCode ? ` · Next: Platform ${nextLeg.originPlatformCode}` : ""
        }`;
        return {
          label: "Transfer in",
          minutes: etaMin,
          targetTimeSec: activeLeg.arrivalSec,
          subtitle,
          titleText: etaMin !== null ? `Transfer in ${etaMin} min` : "On board",
        };
      }
      const baseSub = `Stay on board to ${getStationName(activeLeg.destinationStationId)}`;
      const showMeet =
        activeItinerary &&
        activeItinerary.meetStationId !== activeLeg.originStationId &&
        activeItinerary.meetStationId !== activeLeg.destinationStationId &&
        nowSec !== null &&
        nowSec < activeItinerary.meetTimeSec;
      const subtitle = showMeet
        ? `${baseSub} · Meet at ${getStationName(activeItinerary.meetStationId)} at ${formatClockTime(activeItinerary.meetTimeSec)}`
        : baseSub;
      return {
        label: "Arrive in",
        minutes: etaMin,
        targetTimeSec: activeLeg.arrivalSec,
        subtitle,
        titleText: etaMin !== null ? `Arrive in ${etaMin} min` : "On board",
      };
    }

    if (progress === "ARRIVAL_PROMPT") {
      return {
        headlineOverride: "Arriving now",
        subtitle: `Exit at ${getStationName(activeLeg.destinationStationId)}`,
        titleText: "Arriving now",
      };
    }

    if (progress === "ARRIVED" || progress === "LIKELY_ARRIVED") {
      return {
        headlineOverride: "Arrived",
        subtitle: getStationName(
          session.destination ??
            activeItinerary?.destination ??
            activeItinerary?.meetStationId ??
            myRider?.origin ??
            activeLeg.destinationStationId,
        ),
        titleText: "Arrived",
      };
    }

    if (progress === "ASSUMED_MISSED") {
      return {
        headlineOverride: "Train departed",
        subtitle: "Confirm whether you made it aboard",
        titleText: "Train departed",
      };
    }

    if (progress === "MISSED_STOP") {
      return {
        headlineOverride: "Missed stop",
        subtitle: myRider?.missedStopRecovery
          ? `Exit at ${getStationName(myRider.missedStopRecovery.overshootStationId)} and head back`
          : "Exit at the next stop and head back",
        titleText: "Missed stop",
      };
    }

    if (boardInMinutes === null) return null;
    const label = displayLegIdx > 0 ? "Transfer in" : "Board in";
    const prevLeg = displayLegIdx > 0 ? displayRider.legs[displayLegIdx - 1] : undefined;
    const subtitle =
      displayLegIdx > 0 && prevLeg && nowSec !== null && nowSec < prevLeg.arrivalSec
        ? `Get off at ${getStationName(activeLeg.originStationId)} at ${formatClockTime(prevLeg.arrivalSec)} · Board Platform ${activeLeg.originPlatformCode}`
        : `${getStationName(activeLeg.originStationId)}${
            activeLeg.originPlatformCode ? `, Platform ${activeLeg.originPlatformCode}` : ""
          }`;
    return {
      label,
      minutes: boardInMinutes,
      targetTimeSec: activeLeg.departureSec,
      subtitle,
      titleText: `${label.toLowerCase()} ${boardInMinutes} min`,
    };
  }, [
    activeItinerary,
    activeLeg,
    boardInMinutes,
    displayLegIdx,
    displayRider,
    myRider,
    nowSec,
    session,
  ]);

  const joinAvailability = useSyncAvailabilityCheck({
    origin: joinOrigin,
    code: normalized,
    enabled:
      !SAMPLE_DATA_ONLY &&
      !isParticipant &&
      !watchOnly &&
      session !== null &&
      !session.isLocked &&
      session.riders.length < 4,
  });

  const editAvailability = useSyncAvailabilityCheck({
    origin: editOrigin,
    destination: session?.destination,
    nexusHint: session?.nexusHint,
    enabled: !SAMPLE_DATA_ONLY && editingSelf && editOrigin !== null,
  });

  useEffect(() => {
    if (
      incomingNudgeFrom &&
      myRider?.progress !== "BOARDING_PROMPT" &&
      myRider?.progress !== "ASSUMED_MISSED"
    ) {
      setIncomingNudgeFrom(null);
    }
  }, [incomingNudgeFrom, myRider?.progress]);

  useEffect(() => {
    if (myRider?.progress === "BOARDING_PROMPT" && displayLegIdx > 0 && activeLeg) {
      const key = `${normalized}:${myRider.id}:${displayLegIdx}:${activeLeg.tripId}`;
      if (lastTransferPromptRef.current !== key) {
        lastTransferPromptRef.current = key;
        showToast(
          `Transfer coming up at ${getStationName(activeLeg.originStationId)} — tap Boarded or Missed`,
        );
      }
    }
  }, [activeLeg, displayLegIdx, myRider?.id, myRider?.progress, normalized, showToast]);

  useEffect(() => {
    if (!session) {
      document.title = `Sync ${formatShareCode(normalized)} | Tidebound`;
      return;
    }

    if (session.status === "WAITING") {
      document.title = "Waiting for riders | Tidebound";
    } else if (session.status === "SYNC_OK" && countdownState) {
      document.title = `In sync · ${countdownState.titleText} | Tidebound`;
    } else if (session.status === "ADJUSTED" && countdownState) {
      document.title = `Plan updated · ${countdownState.titleText} | Tidebound`;
    } else if (session.status === "NO_SERVICE") {
      document.title = "No service right now | Tidebound";
    } else if (session.status === "NO_SERVICE_REMAINING") {
      document.title = "No trains left tonight | Tidebound";
    } else if (session.status === "COMPLETED") {
      document.title = "Everyone arrived | Tidebound";
    } else if (session.status === "BROKEN") {
      document.title = "Plan no longer works | Tidebound";
    }
  }, [countdownState, normalized, session]);

  const isHost = Boolean(session && myRider && session.hostRiderId === myRider.id);

  useEffect(() => {
    if (!bufferModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !hostBusy) {
        setBufferModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [bufferModalOpen, hostBusy]);

  const handleLeaveSync = async () => {
    if (!SAMPLE_DATA_ONLY && myRiderId && myRiderToken) {
      setLeaveBusy(true);
      try {
        await removeSyncRider(normalized, myRiderId, myRiderToken);
      } catch {
        // Proceed with local cleanup even if offline/expired.
      } finally {
        setLeaveBusy(false);
      }
    }
    if (!SAMPLE_DATA_ONLY) {
      void unregisterSyncPush(normalized);
    }
    clearStoredRiderCredentials(normalized);
    clearStoredSyncSession(normalized);
    clearSyncAlertOverrides(normalized);
    clearActiveSync(normalized);
    showToast("Left sync");
    router.push("/sync");
  };

  const handleSaveSelfEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myRider || !myRiderToken || !editOrigin) return;
    setEditBusy(true);
    setEditError(null);
    try {
      const res = await updateSyncRider(normalized, myRider.id, myRiderToken, {
        origin: editOrigin,
        label: editLabel.trim() || undefined,
      });
      commitSessionResponse(res, { trigger: true });
      setEditingSelf(false);
      showToast("Updated your station");
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : "Could not update your details.");
    } finally {
      setEditBusy(false);
    }
  };

  const handleRemoveRider = async (targetRiderId: string) => {
    if (!myRiderToken) return;
    setActionBusyRiderId(targetRiderId);
    try {
      const res = await removeSyncRider(normalized, targetRiderId, myRiderToken);
      if (res.session) {
        setSession((cur) => {
          const next = mergeByRevision(cur, res.session!);
          sessionRef.current = next;
          writeStoredSyncSession(next);
          return next;
        });
      }
      setTriggerKey((k) => k + 1);
      showToast("Rider removed");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not remove rider.");
    } finally {
      setActionBusyRiderId(null);
    }
  };

  const handleTransferHost = async (nextHostRiderId: string) => {
    if (!myRiderToken) return;
    setActionBusyRiderId(nextHostRiderId);
    try {
      const res = await transferSyncHost(normalized, myRiderToken, nextHostRiderId);
      commitSessionResponse(res);
      showToast("Host transferred");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not transfer host.");
    } finally {
      setActionBusyRiderId(null);
    }
  };

  const handleHostSettings = async (patch: {
    destination?: StationId | null;
    nexusHint?: StationId | null;
    priority?: SyncPriority;
    padding?: SyncPadding;
    isLocked?: boolean;
  }) => {
    if (!myRiderToken) return;
    setHostBusy(true);
    try {
      const res = await updateSyncSession(normalized, myRiderToken, patch);
      commitSessionResponse(res, { trigger: true });
      if (patch.padding !== undefined) {
        setBufferModalOpen(false);
        setBufferError(null);
        showToast("Buffer updated");
      } else if (patch.isLocked !== undefined) {
        showToast(patch.isLocked ? "Room locked" : "Room unlocked");
      } else if (patch.nexusHint !== undefined) {
        setNexusControlsOpen(false);
        showToast(patch.nexusHint ? "Meeting station updated" : "Meeting station set to auto");
      } else if (patch.priority !== undefined) {
        showToast("Route mode updated");
      } else {
        setHostControlsOpen(false);
        showToast("Destination updated");
      }
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Could not update room.";
      if (patch.padding !== undefined) {
        setBufferError(msg);
      }
      showToast(msg);
    } finally {
      setHostBusy(false);
    }
  };

  const handleSaveBuffer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!bufferMinInput.trim() || !bufferMaxInput.trim()) {
      setBufferError("Enter min and max minutes.");
      return;
    }
    const min = Number(bufferMinInput);
    const max = Number(bufferMaxInput);
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      setBufferError("Enter whole numbers for min and max minutes.");
      return;
    }
    const minMinutes = Math.round(min);
    const maxMinutes = Math.round(max);
    if (minMinutes < 0 || minMinutes > 30) {
      setBufferError("Minimum buffer must be between 0 and 30 minutes.");
      return;
    }
    if (maxMinutes < 1 || maxMinutes > 60) {
      setBufferError("Maximum buffer must be between 1 and 60 minutes.");
      return;
    }
    if (minMinutes > maxMinutes) {
      setBufferError("Minimum buffer cannot exceed maximum buffer.");
      return;
    }
    setBufferError(null);
    void handleHostSettings({ padding: { minMinutes, maxMinutes } });
  };

  const handleEndSyncForAll = async () => {
    if (!myRiderToken) return;
    setHostBusy(true);
    try {
      await endSyncSession(normalized, myRiderToken);
      clearStoredRiderCredentials(normalized);
      clearStoredSyncSession(normalized);
      clearActiveSync(normalized);
      showToast("Sync ended");
      router.push("/sync");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not end sync.");
      setHostBusy(false);
    }
  };

  const handleSubmitSuggestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myRiderToken || !suggestDest) return;
    setSuggestBusy(true);
    try {
      const res = await createSyncChangeRequest(normalized, myRiderToken, suggestDest);
      commitSessionResponse(res);
      setSuggestOpen(false);
      showToast("Suggestion sent to host");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not send suggestion.");
    } finally {
      setSuggestBusy(false);
    }
  };

  const handleResolveRequest = async (requestId: string, decision: "APPROVE" | "DECLINE") => {
    if (!myRiderToken) return;
    setHostBusy(true);
    try {
      const res = await resolveSyncChangeRequest(normalized, requestId, myRiderToken, decision);
      commitSessionResponse(res, { trigger: true });
      showToast(decision === "APPROVE" ? "Destination updated" : "Request declined");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not resolve request.");
    } finally {
      setHostBusy(false);
    }
  };

  const handleCancelRequest = async (requestId: string) => {
    if (!myRiderToken) return;
    setSuggestBusy(true);
    try {
      const res = await cancelSyncChangeRequest(normalized, requestId, myRiderToken);
      commitSessionResponse(res);
      showToast("Suggestion canceled");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not cancel request.");
    } finally {
      setSuggestBusy(false);
    }
  };

  const handleJoinRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinOrigin) return;

    if (SAMPLE_DATA_ONLY) {
      setIsParticipant(true);
      setActiveSync(normalized, Date.now() + 4 * 3600_000);
      const planned = MOCK_SYNC_SESSIONS["K7P4M2"]!;
      setSession({
        ...planned,
        code: normalized,
        riders: [
          planned.riders[0]!,
          {
            id: "rider-maya",
            label: joinName.trim() || "Maya",
            origin: joinOrigin,
            joinedAtMs: Date.now(),
          },
        ],
      });
      showToast("Joined");
      return;
    }

    setJoinBusy(true);
    setJoinError(null);
    try {
      const joined = await joinSyncSession(normalized, {
        origin: joinOrigin,
        label: joinName.trim() || undefined,
      });
      writeStoredRiderCredentials(
        normalized,
        joined.riderId,
        joined.riderToken,
        joined.session.expiresAtMs,
      );
      setActiveSync(joined.session.code, joined.session.expiresAtMs);
      myRiderIdRef.current = joined.riderId;
      myRiderTokenRef.current = joined.riderToken;
      setMyRiderId(joined.riderId);
      setMyRiderToken(joined.riderToken);
      setIsParticipant(true);
      setWatchOnly(false);
      commitSessionResponse(joined, { trigger: true });
      showToast("Joined");
    } catch (err) {
      setJoinError(err instanceof ApiError ? err.message : "Could not join sync session.");
    } finally {
      setJoinBusy(false);
    }
  };

  const handleProgressAction = async (action: SyncRiderProgressAction, tripId?: string) => {
    if (!myRider || !myRiderToken || SAMPLE_DATA_ONLY) return;
    setProgressBusy(true);
    try {
      const res = await submitSyncRiderProgress(normalized, myRider.id, myRiderToken, {
        action,
        tripId,
      });
      removeSyncProgressEntry(normalized, myRider.id);
      commitSessionResponse(res, { trigger: true });
      setIncomingNudgeFrom(null);
    } catch (err) {
      if (isOfflineError(err)) {
        enqueueSyncProgress({ code: normalized, riderId: myRider.id, action, tripId });
        showToast("Saved offline — will sync when signal returns");
      } else {
        showToast(err instanceof Error ? err.message : "Could not update check-in.");
      }
    } finally {
      setProgressBusy(false);
    }
  };

  const handleNudgeRider = async (targetRiderId: string) => {
    if (!myRiderToken || SAMPLE_DATA_ONLY) return;
    setNudgeBusyRiderId(targetRiderId);
    try {
      const res = await nudgeSyncRider(normalized, targetRiderId, myRiderToken);
      commitSessionResponse(res);
      showToast("Nudge sent");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not nudge rider.");
    } finally {
      setNudgeBusyRiderId(null);
    }
  };

  const handleReadyMode = async (nextMode: "ON_TIME" | "CATCH_NEXT") => {
    if (!myRider || !myRiderToken || SAMPLE_DATA_ONLY) return;
    setReadyBusy(true);
    try {
      const res = await updateSyncRider(normalized, myRider.id, myRiderToken, {
        readyMode: nextMode,
      });
      commitSessionResponse(res, { trigger: true });
      showToast(nextMode === "CATCH_NEXT" ? "Switched to next train" : "Switched back to on time");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not update train readiness.");
    } finally {
      setReadyBusy(false);
    }
  };

  const handleSelectCar = async (nextCar: SyncCarPosition | null) => {
    if (!myRider || !myRiderToken || SAMPLE_DATA_ONLY) return;
    setCarBusy(true);
    try {
      const res = await updateSyncRider(normalized, myRider.id, myRiderToken, {
        carPosition: nextCar,
      });
      commitSessionResponse(res);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not update car.");
    } finally {
      setCarBusy(false);
    }
  };

  const handleReturnSync = async () => {
    if (!session || !myRider || SAMPLE_DATA_ONLY) return;
    const returnOrigin = session.destination ?? session.itinerary?.meetStationId ?? myRider.origin;
    const returnDest = returnOrigin !== myRider.origin ? myRider.origin : undefined;
    setReturnBusy(true);
    try {
      const created = await createSyncSession({
        origin: returnOrigin,
        destination: returnDest,
        label: myRider.label,
      });
      writeStoredRiderCredentials(
        created.session.code,
        created.riderId,
        created.riderToken,
        created.session.expiresAtMs,
      );
      writeStoredSyncSession(created.session);
      setActiveSync(created.session.code, created.session.expiresAtMs);
      reportSnapshot(created.snapshot);
      showToast("Return sync started");
      router.push(`/sync/${created.session.code}`);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not start return sync.");
    } finally {
      setReturnBusy(false);
    }
  };

  const handleFindNewPlan = async () => {
    if (SAMPLE_DATA_ONLY) {
      const recovered = MOCK_SYNC_SESSIONS["A4D9R3"]!;
      setSession({
        ...recovered,
        code: normalized,
        status: "SYNC_OK",
        changedFields: { departureTime: true, meetTime: true },
      });
      setTriggerKey((k) => k + 1);
      showToast("New plan ready");
      return;
    }

    try {
      const res = await planSyncSession(normalized, undefined, myRiderToken);
      commitSessionResponse(res, { diffFields: true, trigger: true });
      showToast(res.itinerary ? "New plan ready" : "No replacement trip found yet");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not find a new plan.");
    }
  };

  if (loading) {
    return (
      <div className={`container ${styles.page}`}>
        <p className="type-body" style={{ color: "var(--text-2)" }}>
          Loading sync {formatShareCode(normalized)}...
        </p>
      </div>
    );
  }

  if (terminatedMessage) {
    return (
      <div className={`container ${styles.page}`}>
        <div className={styles.expiredBox} role="status">
          <h1 className="type-title">Sync ended</h1>
          <p className="type-body" style={{ color: "var(--text-2)" }}>
            {terminatedMessage}
          </p>
          <div>
            <Link href="/sync" className="type-small-strong hairline-link">
              Go to Train Sync
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Unknown or expired code (§11.7 & §12.4 #16)
  if (!session) {
    return (
      <div className={`container ${styles.page}`}>
        <div className={styles.expiredBox}>
          <h1 className="type-title">{expiredRoom ? "Sync expired" : "Sync unavailable"}</h1>
          <p className="type-body" style={{ color: "var(--text-2)" }}>
            {expiredRoom ? "This sync expired after 4 hours." : ERROR_COPY.invalidOrExpiredSyncCode}
          </p>
          <div>
            <Link href="/sync" className="type-small-strong hairline-link">
              {expiredRoom ? "Start a new sync" : "Go to Train Sync"}
            </Link>
          </div>
        </div>

        {SAMPLE_DATA_ONLY && <PreviewLinksBar currentCode={normalized} />}
      </div>
    );
  }

  // Non-rider visiting an open link `/sync/W8T2N9` -> join panel pre-filled (works even if room already planned for 2..3 riders)
  if (!isParticipant && !watchOnly && !session.isLocked && session.riders.length < 4) {
    return (
      <div className={`container ${styles.page}`}>
        <h1 className="type-title">Join sync {formatShareCode(session.code)}</h1>
        <form onSubmit={handleJoinRoom} className={styles.joinFallbackCard}>
          <SyncRoomPreviewCard status="loaded" code={session.code} session={session} />
          <StationPicker
            label="Your station"
            value={joinOrigin}
            onSelect={(id) => {
              setJoinOrigin(id);
              setJoinError(null);
            }}
          />
          <TextInput
            label="Your name"
            placeholder="Shown to the group"
            value={joinName}
            onChange={(e) => setJoinName(e.target.value)}
          />
          <SyncAvailabilityNotice
            availability={joinAvailability}
            onUseStation={(id) => {
              setJoinOrigin(id);
              setJoinError(null);
            }}
          />
          {joinError && (
            <p className="type-small" style={{ color: "var(--signal-critical)" }} role="alert">
              {joinError}
            </p>
          )}
          <div className={styles.rightActions}>
            <Button
              type="submit"
              variant="primary"
              mobileLarge
              disabled={
                joinBusy ||
                session.isLocked ||
                session.riders.length >= 4 ||
                (joinAvailability !== null && !joinAvailability.canProceed)
              }
            >
              {joinBusy ? "Joining sync..." : "Join sync"}
            </Button>
            {session.riders.length >= 2 && (
              <Button variant="quiet" onClick={() => setWatchOnly(true)}>
                Just watch live plan
              </Button>
            )}
          </div>
        </form>
      </div>
    );
  }

  const activeDisplayLeg = activeLeg;
  const showCountdown = Boolean(countdownState) && session.status !== "WAITING";
  const pendingRequests = session.pendingRequests ?? [];

  const isBoardedOrArriving =
    myRider?.progress === "BOARDED" ||
    myRider?.progress === "ARRIVAL_PROMPT" ||
    myRider?.progress === "ARRIVED" ||
    myRider?.progress === "LIKELY_ARRIVED";
  const isSpecialWarning =
    myRider?.progress === "ASSUMED_MISSED" || myRider?.progress === "MISSED_STOP";

  const heroStationName =
    activeDisplayLeg && !isSpecialWarning
      ? getStationName(
          isBoardedOrArriving
            ? activeDisplayLeg.destinationStationId
            : activeDisplayLeg.originStationId,
        )
      : undefined;
  const heroPlatformCode =
    activeDisplayLeg && !isSpecialWarning && !isBoardedOrArriving
      ? activeDisplayLeg.originPlatformCode || undefined
      : undefined;
  const heroClockTime =
    activeDisplayLeg && !isSpecialWarning
      ? formatClockTime(
          isBoardedOrArriving ? activeDisplayLeg.arrivalSec : activeDisplayLeg.departureSec,
        )
      : undefined;
  const heroSubtitle =
    isSpecialWarning || isBoardedOrArriving || displayLegIdx > 0
      ? countdownState?.subtitle
      : undefined;

  const heroNextSummary = (() => {
    if (!activeItinerary || !displayRider || !activeDisplayLeg || isSpecialWarning)
      return undefined;
    const nextLeg = displayRider.legs[displayLegIdx + 1];
    if (nextLeg) {
      const destPart = activeItinerary.destination
        ? ` → ${getStationName(activeItinerary.destination)} ${formatClockTime(displayRider.finalArrivalSec)}`
        : "";
      return `Next: Transfer at ${getStationName(nextLeg.originStationId)} (Pl. ${nextLeg.originPlatformCode}) · ${formatClockTime(nextLeg.departureSec)}${destPart}`;
    }
    if (!isBoardedOrArriving) {
      if (
        activeItinerary.destination &&
        activeItinerary.meetStationId !== activeItinerary.destination &&
        activeItinerary.meetStationId !== activeDisplayLeg.originStationId
      ) {
        return `Meet at ${getStationName(activeItinerary.meetStationId)} ${formatClockTime(activeItinerary.meetTimeSec)} → ${getStationName(activeItinerary.destination)} ${formatClockTime(displayRider.finalArrivalSec)}`;
      }
      return `Arrive ${getStationName(activeItinerary.destination ?? activeItinerary.meetStationId)} at ${formatClockTime(displayRider.finalArrivalSec)}`;
    }
    return undefined;
  })();

  const checkinControls =
    isRecognizedRider &&
    myRider &&
    !SAMPLE_DATA_ONLY &&
    session.status !== "COMPLETED" &&
    session.status !== "NO_SERVICE_REMAINING"
      ? (() => {
          const timeToDepSec =
            activeDisplayLeg && nowSec !== null ? activeDisplayLeg.departureSec - nowSec : null;
          const inBoardingWindow =
            Boolean(activeDisplayLeg) &&
            (myRider.progress === "BOARDING_PROMPT" ||
              ((!myRider.progress || myRider.progress === "WAITING") &&
                timeToDepSec !== null &&
                timeToDepSec <= BOARDING_LEAD_SEC));
          const showReadyToggle =
            Boolean(activeDisplayLeg) &&
            (!myRider.progress || myRider.progress === "WAITING") &&
            !inBoardingWindow &&
            timeToDepSec !== null &&
            timeToDepSec > BOARDING_LEAD_SEC;
          const readyValue: "ON_TIME" | "CATCH_NEXT" = myRider.skippedTripId
            ? "CATCH_NEXT"
            : "ON_TIME";

          const hasAnyCheckin =
            inBoardingWindow ||
            myRider.progress === "BOARDED" ||
            myRider.progress === "ARRIVAL_PROMPT" ||
            showReadyToggle ||
            ((myRider.progress === "WAITING" || myRider.progress === "BOARDING_PROMPT") &&
              canShowMissedStop(myRider, activeDisplayLeg, nowSec, coarseNowMs));

          if (!hasAnyCheckin) return null;

          return (
            <div className={styles.checkinSection}>
              {inBoardingWindow && activeDisplayLeg && (
                <div className={styles.checkinStack}>
                  {displayLegIdx > 0 && (
                    <p className="type-small-strong" style={{ color: "var(--text-1)" }}>
                      Transfer at {getStationName(activeDisplayLeg.originStationId)} · Platform{" "}
                      {activeDisplayLeg.originPlatformCode} at{" "}
                      {formatClockTime(activeDisplayLeg.departureSec)} — did you board?
                    </p>
                  )}
                  <div className={styles.checkinBar}>
                    <Button
                      variant="primary"
                      disabled={progressBusy}
                      onClick={() => void handleProgressAction("BOARDED", activeDisplayLeg.tripId)}
                    >
                      Boarded
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={progressBusy}
                      onClick={() => void handleProgressAction("MISSED", activeDisplayLeg.tripId)}
                    >
                      Missed
                    </Button>
                  </div>
                </div>
              )}

              {(myRider.progress === "BOARDED" ||
                (myRider.progress === "ARRIVAL_PROMPT" && Boolean(myRider.boardedTripId))) && (
                <div className={styles.checkinStack}>
                  <div className={styles.checkinBar}>
                    {myRider.progress === "ARRIVAL_PROMPT" ? (
                      <Button
                        variant="primary"
                        disabled={progressBusy}
                        onClick={() => void handleProgressAction("ARRIVED")}
                      >
                        Arrived
                      </Button>
                    ) : (
                      <span className="type-small-strong" style={{ color: "var(--signal-fine)" }}>
                        On board
                        {myRider.liveTrainStatus?.nextStationId
                          ? ` · ${myRider.liveTrainStatus.status === "AT_STATION" ? "At" : "Next"} ${getStationName(myRider.liveTrainStatus.nextStationId)}`
                          : ""}
                      </span>
                    )}
                    <Button
                      variant="quiet"
                      disabled={progressBusy}
                      onClick={() => void handleProgressAction("UNDO_BOARDED")}
                    >
                      Not on this train?
                    </Button>
                    {canShowMissedStop(myRider, activeDisplayLeg, nowSec, coarseNowMs) && (
                      <Button
                        variant={myRider.progress === "ARRIVAL_PROMPT" ? "secondary" : "quiet"}
                        disabled={progressBusy}
                        onClick={() => void handleProgressAction("MISSED_STOP")}
                      >
                        Missed stop
                      </Button>
                    )}
                  </div>
                  {(() => {
                    const liveLength = myRider.liveTrainStatus?.trainLength;
                    const carLength =
                      liveLength && liveLength >= 2 && liveLength <= 10
                        ? liveLength
                        : myRider.carPosition?.mode === "car"
                          ? myRider.carPosition.totalCars
                          : null;
                    return (
                      <div className={styles.carSelectRow}>
                        <label
                          htmlFor={carSelectId}
                          className="type-small"
                          style={{ color: "var(--text-2)" }}
                        >
                          Car:
                        </label>
                        <select
                          id={carSelectId}
                          className={`${styles.carSelect} tnum`}
                          value={encodeCarPosition(myRider.carPosition)}
                          disabled={carBusy}
                          onChange={(e) =>
                            void handleSelectCar(decodeCarPosition(e.target.value, carLength))
                          }
                        >
                          <option value="">Not set</option>
                          <option value="zone:front">Front</option>
                          <option value="zone:middle">Middle</option>
                          <option value="zone:back">Back</option>
                          {carLength &&
                            Array.from({ length: carLength }, (_, i) => i + 1).map((carNum) => (
                              <option key={carNum} value={`car:${carNum}`}>
                                {`#${carNum}`}
                              </option>
                            ))}
                        </select>
                      </div>
                    );
                  })()}
                </div>
              )}

              {myRider.progress === "ARRIVAL_PROMPT" && !myRider.boardedTripId && (
                <div className={styles.checkinBar}>
                  <Button
                    variant="primary"
                    disabled={progressBusy}
                    onClick={() => void handleProgressAction("ARRIVED")}
                  >
                    Arrived
                  </Button>
                </div>
              )}

              {showReadyToggle && (
                <ReadyModeControl
                  readyValue={readyValue}
                  readyBusy={readyBusy}
                  lastReadyToggleAtMs={myRider.lastReadyToggleAtMs}
                  onChange={(nextMode) => void handleReadyMode(nextMode)}
                />
              )}

              {(myRider.progress === "WAITING" || myRider.progress === "BOARDING_PROMPT") &&
                canShowMissedStop(myRider, activeDisplayLeg, nowSec, coarseNowMs) && (
                  <div className={styles.checkinBar}>
                    <Button
                      variant="quiet"
                      disabled={progressBusy}
                      onClick={() => void handleProgressAction("MISSED_STOP")}
                    >
                      Missed stop
                    </Button>
                  </div>
                )}
            </div>
          );
        })()
      : null;

  const destinationLabel = session.destination
    ? getStationName(session.destination)
    : "Meet on train";
  const showHostActions = isHost && Boolean(myRiderToken) && !SAMPLE_DATA_ONLY;
  const showGuestSuggest =
    !isHost && isRecognizedRider && Boolean(myRiderToken) && !SAMPLE_DATA_ONLY;

  const tripSettingsBlock = (
    <div className={styles.directSettingsList}>
      <div className={styles.directSettingRow}>
        <div className={styles.directSettingCopy}>
          <span className="type-small" style={{ color: "var(--text-2)" }}>
            Destination
          </span>
          <span className="type-small-strong">{destinationLabel}</span>
        </div>
        {showHostActions && (
          <Button
            variant="quiet"
            onClick={() => {
              setHostDestInput(session.destination ?? null);
              setHostControlsOpen((o) => !o);
            }}
          >
            {hostControlsOpen ? "Close" : "Change"}
          </Button>
        )}
        {showGuestSuggest && (
          <Button
            variant="quiet"
            onClick={() => {
              setSuggestDest(session.destination ?? null);
              setSuggestOpen((o) => !o);
            }}
          >
            {suggestOpen ? "Close" : "Suggest"}
          </Button>
        )}
      </div>

      {showHostActions && hostControlsOpen && (
        <div className={styles.inlineEditor}>
          <StationPicker
            label="Shared destination"
            value={hostDestInput}
            onSelect={(id) => setHostDestInput(id)}
          />
          <div className={styles.rightActions}>
            <Button
              variant="primary"
              disabled={hostBusy || !hostDestInput}
              onClick={() => void handleHostSettings({ destination: hostDestInput })}
            >
              Save destination
            </Button>
            {session.destination && (
              <Button
                variant="secondary"
                disabled={hostBusy}
                onClick={() => void handleHostSettings({ destination: null })}
              >
                Meet anywhere
              </Button>
            )}
            <Button variant="quiet" onClick={() => setHostControlsOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {showGuestSuggest && suggestOpen && (
        <form onSubmit={handleSubmitSuggestion} className={styles.inlineEditor}>
          <StationPicker
            label="Suggested destination"
            value={suggestDest}
            onSelect={(id) => setSuggestDest(id)}
          />
          <div className={styles.rightActions}>
            <Button type="submit" variant="primary" disabled={suggestBusy || !suggestDest}>
              {suggestBusy ? "Sending..." : "Send to host"}
            </Button>
            <Button variant="quiet" onClick={() => setSuggestOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      <div className={styles.directSettingRow}>
        <div className={styles.directSettingCopy}>
          <span className="type-small" style={{ color: "var(--text-2)" }}>
            Meeting station
          </span>
          <span className="type-small-strong">
            {session.nexusHint ? getStationName(session.nexusHint) : "Auto"}
          </span>
        </div>
        {showHostActions && (
          <NexusChangeButton
            open={nexusControlsOpen}
            hasNexus={Boolean(session.nexusHint)}
            lastNexusChangeAtMs={session.lastNexusChangeAtMs}
            busy={hostBusy}
            onToggle={() => {
              setHostNexusInput(session.nexusHint ?? null);
              setNexusControlsOpen((o) => !o);
            }}
          />
        )}
      </div>

      {showHostActions && nexusControlsOpen && (
        <div className={styles.inlineEditor}>
          <StationPicker
            label="Meeting station"
            placeholder="Search transfer station"
            value={hostNexusInput}
            onSelect={(id) => setHostNexusInput(id)}
          />
          <div className={styles.rightActions}>
            <Button
              variant="primary"
              disabled={hostBusy || !hostNexusInput || hostNexusInput === session.nexusHint}
              onClick={() => void handleHostSettings({ nexusHint: hostNexusInput })}
            >
              Save meeting station
            </Button>
            {session.nexusHint && (
              <Button
                variant="secondary"
                disabled={hostBusy}
                onClick={() => void handleHostSettings({ nexusHint: null })}
              >
                Let Tidebound pick
              </Button>
            )}
            <Button variant="quiet" onClick={() => setNexusControlsOpen(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {!session.nexusHint && session.destination && (
        <div className={styles.directSettingRow}>
          <div className={styles.directSettingCopy}>
            <span className="type-small" style={{ color: "var(--text-2)" }}>
              Auto mode
            </span>
            {!showHostActions && (
              <span className="type-small-strong">
                {session.priority === "fastest" ? "Fastest arrival" : "Meet ASAP"}
              </span>
            )}
          </div>
          {showHostActions && (
            <SegmentedControl
              ariaLabel="Auto route priority"
              disabled={hostBusy}
              value={session.priority === "fastest" ? "fastest" : "meet-asap"}
              onChange={(next) => void handleHostSettings({ priority: next })}
              options={[
                { value: "meet-asap", label: "Meet ASAP" },
                { value: "fastest", label: "Fastest" },
              ]}
            />
          )}
        </div>
      )}

      <div className={styles.directSettingRow}>
        <div className={styles.directSettingCopy}>
          <span className="type-small" style={{ color: "var(--text-2)" }}>
            Meeting buffer
          </span>
          <span className="type-small-strong tnum">
            {session.padding.minMinutes}–{session.padding.maxMinutes} min
          </span>
        </div>
        {showHostActions && (
          <Button
            variant="quiet"
            onClick={() => {
              setBufferMinInput(String(session.padding.minMinutes));
              setBufferMaxInput(String(session.padding.maxMinutes));
              setBufferError(null);
              setRoomSettingsOpen(false);
              setBufferModalOpen(true);
            }}
          >
            Change
          </Button>
        )}
      </div>

      {showHostActions && (
        <div className={styles.directSettingRow}>
          <div className={styles.directSettingCopy}>
            <span className="type-small" style={{ color: "var(--text-2)" }}>
              Room access
            </span>
            <span className="type-small-strong tnum">
              {session.isLocked ? "Locked" : `Open (${session.riders.length}/4)`}
            </span>
          </div>
          <Button
            variant="quiet"
            disabled={hostBusy}
            onClick={() => void handleHostSettings({ isLocked: !session.isLocked })}
          >
            {session.isLocked ? "Unlock" : "Lock"}
          </Button>
        </div>
      )}

      {(isRecognizedRider || (SAMPLE_DATA_ONLY && session.status === "WAITING")) && (
        <div className={`${styles.rightActions} ${styles.directSettingsFooter}`}>
          {SAMPLE_DATA_ONLY && session.status === "WAITING" && (
            <Button variant="secondary" onClick={() => setIsParticipant(false)}>
              Preview friend join screen
            </Button>
          )}
          {isRecognizedRider && (
            <Button variant="secondary" disabled={leaveBusy} onClick={() => void handleLeaveSync()}>
              {leaveBusy ? "Leaving..." : "Leave sync"}
            </Button>
          )}
          {showHostActions &&
            (confirmEndOpen ? (
              <>
                <Button
                  variant="primary"
                  disabled={hostBusy}
                  onClick={() => void handleEndSyncForAll()}
                >
                  Confirm end sync
                </Button>
                <Button variant="quiet" onClick={() => setConfirmEndOpen(false)}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button variant="quiet" onClick={() => setConfirmEndOpen(true)}>
                End sync for all
              </Button>
            ))}
        </div>
      )}
    </div>
  );

  return (
    <div className={`container ${styles.page}`}>
      <h1 className="sr-only">Train Sync {formatShareCode(session.code)}</h1>

      <div className={styles.layoutGrid}>
        {/* Left 7 columns */}
        <div className={styles.leftCol}>
          <SyncStatusBanner
            session={session}
            myRiderId={myRiderId}
            boardInMinutes={boardInMinutes}
            onFindNewPlan={isRecognizedRider || SAMPLE_DATA_ONLY ? handleFindNewPlan : undefined}
            onChangeOrigin={
              isRecognizedRider && myRider && myRiderToken
                ? () => {
                    setEditOrigin(myRider.origin);
                    setEditLabel(myRider.label);
                    setEditError(null);
                    setEditingSelf(true);
                  }
                : undefined
            }
            onLeaveSync={isRecognizedRider && !SAMPLE_DATA_ONLY ? handleLeaveSync : undefined}
            onReturnSync={
              isRecognizedRider && myRider && !SAMPLE_DATA_ONLY && session.status === "COMPLETED"
                ? handleReturnSync
                : undefined
            }
            onOpenRoomSettings={() => setRoomSettingsOpen(true)}
            returnBusy={returnBusy}
          />

          {session.lastChangeSummary &&
            (session.status === "ADJUSTED" || session.status === "BROKEN") && (
              <p className="type-small" style={{ color: "var(--text-2)" }}>
                {session.lastChangeSummary}
              </p>
            )}

          {incomingNudgeFrom &&
            myRider &&
            (myRider.progress === "BOARDING_PROMPT" || myRider.progress === "ASSUMED_MISSED") && (
              <div className={`${styles.controlCard} ${styles.attentionCard}`} role="status">
                <p className="type-small-strong">
                  {incomingNudgeFrom} nudged you — did you make your train?
                </p>
                <div className={styles.rightActions}>
                  <Button
                    variant="primary"
                    disabled={progressBusy}
                    onClick={() => void handleProgressAction("BOARDED", activeDisplayLeg?.tripId)}
                  >
                    Boarded
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={progressBusy}
                    onClick={() => void handleProgressAction("MISSED", activeDisplayLeg?.tripId)}
                  >
                    Missed
                  </Button>
                  <Button variant="quiet" onClick={() => setIncomingNudgeFrom(null)}>
                    Dismiss
                  </Button>
                </div>
              </div>
            )}

          {myRider?.progress === "ASSUMED_MISSED" && (
            <div className={`${styles.controlCard} ${styles.attentionCard}`} role="status">
              <p className="type-small-strong">
                Looks like you missed the{" "}
                {activeDisplayLeg ? `${formatClockTime(activeDisplayLeg.departureSec)} ` : ""}train
              </p>
              <p className="type-small" style={{ color: "var(--text-2)" }}>
                Confirm so we can switch the group to the next train, or let us know if you made it
                aboard.
              </p>
              <div className={styles.rightActions}>
                <Button
                  variant="primary"
                  disabled={progressBusy}
                  onClick={() => void handleProgressAction("MADE_IT")}
                >
                  I actually made it
                </Button>
                <Button
                  variant="secondary"
                  disabled={progressBusy}
                  onClick={() => void handleProgressAction("SWITCH_TO_STANDBY")}
                >
                  Switch to next train
                </Button>
              </div>
            </div>
          )}

          {myRider &&
            myRider.progress !== "ASSUMED_MISSED" &&
            myRider.assumedMissedTripId &&
            myRider.undoDeadlineMs != null &&
            coarseNowMs > 0 &&
            coarseNowMs <= myRider.undoDeadlineMs && (
              <div className={styles.controlCard} role="status">
                <div className={styles.rightActions}>
                  <span className="type-small" style={{ color: "var(--text-2)" }}>
                    Switched to next train
                  </span>
                  <Button
                    variant="quiet"
                    disabled={progressBusy}
                    onClick={() => void handleProgressAction("MADE_IT")}
                  >
                    I made the earlier train
                  </Button>
                </div>
              </div>
            )}

          {myRider?.progress === "MISSED_STOP" && (
            <div className={`${styles.controlCard} ${styles.attentionCard}`} role="status">
              <p className="type-small-strong">Missed your stop</p>
              <p className="type-small" style={{ color: "var(--text-2)" }}>
                {myRider.missedStopRecovery
                  ? `Get off at ${getStationName(myRider.missedStopRecovery.overshootStationId)} and take the ${myRider.missedStopRecovery.returnHeadsign} train (Platform ${myRider.missedStopRecovery.returnPlatformCode}) at ${formatClockTime(myRider.missedStopRecovery.departureSec)} back toward ${getStationName(myRider.missedStopRecovery.targetStationId)}.`
                  : `Get off at the next station and take the opposite-direction train back toward ${getStationName(activeDisplayLeg?.destinationStationId ?? session.destination ?? session.itinerary?.meetStationId ?? myRider.origin)}.`}
              </p>
              <div>
                <Button
                  variant="secondary"
                  disabled={progressBusy}
                  onClick={() => void handleProgressAction("UNDO_TRANSFER")}
                >
                  I&apos;m back on track
                </Button>
              </div>
            </div>
          )}

          {myRider?.progress === "LIKELY_ARRIVED" &&
            (!myRider.undoDeadlineMs ||
              coarseNowMs === 0 ||
              coarseNowMs <= myRider.undoDeadlineMs) && (
              <div className={styles.controlCard} role="status">
                <div className={styles.rightActions}>
                  <span className="type-small" style={{ color: "var(--text-2)" }}>
                    Looks like you arrived
                  </span>
                  <Button
                    variant="quiet"
                    disabled={progressBusy}
                    onClick={() => void handleProgressAction("UNDO_TRANSFER")}
                  >
                    Undo
                  </Button>
                </div>
              </div>
            )}

          {!isRecognizedRider && !SAMPLE_DATA_ONLY && (
            <div className={styles.controlCard}>
              <p className="type-small" style={{ color: "var(--text-2)" }}>
                {session.isLocked
                  ? "This sync is locked by the host (read-only view)."
                  : session.riders.length >= 4
                    ? "Room is full (4/4 riders · read-only view)."
                    : "Viewing live sync."}
              </p>
              {!session.isLocked && session.riders.length < 4 && (
                <div>
                  <Button variant="secondary" onClick={() => setWatchOnly(false)}>
                    Join this sync
                  </Button>
                </div>
              )}
            </div>
          )}

          {pendingRequests.map((pendingReq) => (
            <div
              key={pendingReq.id}
              className={styles.controlCard}
              role="region"
              aria-label="Destination suggestion"
            >
              <p className="type-small-strong">
                {pendingReq.riderLabel} suggested{" "}
                {pendingReq.destination ? getStationName(pendingReq.destination) : "no destination"}
              </p>
              <p className="type-small" style={{ color: "var(--text-2)" }}>
                {pendingReq.impactSummary}
              </p>
              <div className={styles.rightActions}>
                {isHost && (
                  <>
                    <Button
                      variant="primary"
                      disabled={hostBusy || !pendingReq.compatible}
                      onClick={() => void handleResolveRequest(pendingReq.id, "APPROVE")}
                    >
                      Approve &amp; replan
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={hostBusy}
                      onClick={() => void handleResolveRequest(pendingReq.id, "DECLINE")}
                    >
                      Decline
                    </Button>
                  </>
                )}
                {pendingReq.riderId === myRiderId && (
                  <Button
                    variant="quiet"
                    disabled={suggestBusy}
                    onClick={() => void handleCancelRequest(pendingReq.id)}
                  >
                    Cancel request
                  </Button>
                )}
              </div>
            </div>
          ))}

          {(offline || socketDisconnected) && (
            <p className="type-small" style={{ color: "var(--text-2)" }}>
              You&apos;ll get updates automatically when you&apos;re back online.
            </p>
          )}

          {session.status === "WAITING" && (
            <div className={styles.waitingShareMobile}>
              <ShareCard code={session.code} expiresAtMs={session.expiresAtMs} />
            </div>
          )}

          {showCountdown && countdownState && (
            <div className={styles.planCard}>
              <div className={`${styles.planCardSection} ${styles.planCardCountdown}`}>
                <SyncCountdown
                  label={countdownState.label}
                  minutes={countdownState.minutes}
                  targetTimeSec={countdownState.targetTimeSec}
                  headlineOverride={countdownState.headlineOverride}
                  subtitle={heroSubtitle}
                  lineId={activeDisplayLeg?.lineId}
                  headsign={activeDisplayLeg?.headsign}
                  stationName={heroStationName}
                  platformCode={heroPlatformCode}
                  clockTime={heroClockTime}
                  nextSummary={heroNextSummary}
                  actions={checkinControls}
                  changed={Boolean(session.changedFields?.departureTime)}
                  changeTriggerKey={triggerKey}
                />
              </div>
            </div>
          )}

          {!showCountdown && checkinControls && (
            <div className={styles.planCard}>{checkinControls}</div>
          )}

          {activeItinerary && (
            <div className={styles.routeCard}>
              <p className="type-small-strong" style={{ color: "var(--text-2)" }}>
                {session.status === "BROKEN" && session.brokenReplacementItinerary
                  ? "New plan"
                  : "Group route"}
              </p>
              <MergeDiagram
                itinerary={activeItinerary}
                riderNames={session.riders.map((r) => r.label || r.id)}
                localRiderId={myRiderId}
                localProgress={myRider?.progress}
                localActiveLegIndex={myRider?.activeLegIndex ?? 0}
                changedFields={session.changedFields}
                changeTriggerKey={triggerKey}
                collapsibleInstructions
              />
            </div>
          )}
        </div>

        {/* Right 5 columns */}
        <aside className={styles.rightCol} aria-label="Sync details">
          {session.status === "WAITING" && (
            <div className={styles.waitingShareDesktop}>
              <ShareCard code={session.code} expiresAtMs={session.expiresAtMs} />
            </div>
          )}

          <div className={styles.metaCard}>
            <RiderList
              session={session}
              myRiderId={myRiderId}
              busyRiderId={actionBusyRiderId}
              onEditSelf={
                isRecognizedRider && myRider && myRiderToken
                  ? () => {
                      setEditOrigin(myRider.origin);
                      setEditLabel(myRider.label);
                      setEditError(null);
                      setEditingSelf((open) => !open);
                    }
                  : undefined
              }
              onRemoveRider={isHost && myRiderToken ? handleRemoveRider : undefined}
              onTransferHost={isHost && myRiderToken ? handleTransferHost : undefined}
              onNudgeRider={
                isHost && myRiderToken && !SAMPLE_DATA_ONLY ? handleNudgeRider : undefined
              }
              nudgeBusyRiderId={nudgeBusyRiderId}
              nowMs={coarseNowMs}
            />

            {editingSelf && myRider && (
              <form onSubmit={handleSaveSelfEdit} className={styles.inlineEditor}>
                <StationPicker
                  label="Your station"
                  value={editOrigin}
                  onSelect={(id) => {
                    setEditOrigin(id);
                    setEditError(null);
                  }}
                />
                <TextInput
                  label="Your name"
                  value={editLabel}
                  onChange={(e) => setEditLabel(e.target.value)}
                />
                <SyncAvailabilityNotice
                  availability={editAvailability}
                  onUseStation={(id) => setEditOrigin(id)}
                />
                {editError && (
                  <p
                    className="type-small"
                    style={{ color: "var(--signal-critical)" }}
                    role="alert"
                  >
                    {editError}
                  </p>
                )}
                <div className={styles.rightActions}>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={
                      editBusy ||
                      !editOrigin ||
                      (editAvailability !== null && !editAvailability.canProceed)
                    }
                  >
                    {editBusy ? "Saving..." : "Save"}
                  </Button>
                  <Button variant="quiet" onClick={() => setEditingSelf(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            )}

            <div className={styles.desktopTripSettings}>{tripSettingsBlock}</div>
          </div>

          <button
            type="button"
            className={styles.mobileSettingsTrigger}
            onClick={() => setRoomSettingsOpen(true)}
          >
            <span
              className={`type-small tnum ${styles.mobileSettingsSummary}`}
              style={{ color: "var(--text-2)" }}
            >
              {destinationLabel} · {session.padding.minMinutes}–{session.padding.maxMinutes}m ·{" "}
              {session.isLocked ? "Locked" : "Open"}
            </span>
            <span
              className={`type-small-strong ${styles.mobileSettingsAction}`}
              style={{ color: "var(--text-1)" }}
            >
              Room settings ›
            </span>
          </button>
        </aside>
      </div>

      {roomSettingsOpen && (
        <div
          className={`${styles.modalScrim} ${styles.sheetScrimMobile}`}
          onClick={(e) => {
            if (e.target === e.currentTarget && !hostBusy && !suggestBusy && !leaveBusy) {
              setRoomSettingsOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sync-room-settings-title"
            className={`${styles.modalDialog} ${styles.sheetDialogMobile}`}
          >
            <div className={styles.modalHeader}>
              <h2 id="sync-room-settings-title" className="type-heading">
                Room settings
              </h2>
              <IconButton
                aria-label="Close room settings"
                onClick={() => setRoomSettingsOpen(false)}
              >
                <X size={18} strokeWidth={1.75} aria-hidden="true" />
              </IconButton>
            </div>
            {tripSettingsBlock}
          </div>
        </div>
      )}

      {bufferModalOpen && isHost && session && (
        <div
          className={styles.modalScrim}
          onClick={(e) => {
            if (e.target === e.currentTarget && !hostBusy) {
              setBufferModalOpen(false);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sync-buffer-modal-title"
            className={styles.modalDialog}
          >
            <div className={styles.modalHeader}>
              <h2 id="sync-buffer-modal-title" className="type-heading">
                Meeting buffer
              </h2>
              <IconButton
                aria-label="Close buffer dialog"
                disabled={hostBusy}
                onClick={() => setBufferModalOpen(false)}
              >
                <X size={18} strokeWidth={1.75} aria-hidden="true" />
              </IconButton>
            </div>
            <p className="type-small" style={{ color: "var(--text-2)" }}>
              How many minutes ahead of the shared train riders should arrive at the meeting
              station.
            </p>
            <div className={styles.chipRow} role="group" aria-label="Buffer presets">
              {BUFFER_PRESETS.map((preset) => (
                <FilterChip
                  key={preset.label}
                  selected={
                    bufferMinInput === String(preset.minMinutes) &&
                    bufferMaxInput === String(preset.maxMinutes)
                  }
                  disabled={hostBusy}
                  onClick={() => {
                    setBufferMinInput(String(preset.minMinutes));
                    setBufferMaxInput(String(preset.maxMinutes));
                    setBufferError(null);
                  }}
                >
                  {preset.label}
                </FilterChip>
              ))}
            </div>
            <form onSubmit={handleSaveBuffer} className={styles.checkinStack}>
              <div className={styles.bufferInputsGrid}>
                <TextInput
                  label="Min (min)"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={30}
                  value={bufferMinInput}
                  onChange={(e) => {
                    setBufferMinInput(e.target.value);
                    setBufferError(null);
                  }}
                />
                <TextInput
                  label="Max (min)"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={60}
                  value={bufferMaxInput}
                  onChange={(e) => {
                    setBufferMaxInput(e.target.value);
                    setBufferError(null);
                  }}
                />
              </div>
              {bufferError && (
                <p className="type-small" style={{ color: "var(--signal-critical)" }} role="alert">
                  {bufferError}
                </p>
              )}
              <div className={styles.modalActions}>
                <Button
                  variant="quiet"
                  disabled={hostBusy}
                  onClick={() => setBufferModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={hostBusy}>
                  {hostBusy ? "Saving..." : "Save buffer"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {SAMPLE_DATA_ONLY && (
        <PreviewLinksBar
          currentCode={normalized}
          onTriggerAdjust={() => {
            const adj = MOCK_SYNC_SESSIONS["A4D9R3"]!;
            setSession({ ...adj, code: normalized });
            setTriggerKey((k) => k + 1);
          }}
        />
      )}
    </div>
  );
}

function NexusChangeButton({
  open,
  hasNexus,
  lastNexusChangeAtMs,
  busy,
  onToggle,
}: {
  open: boolean;
  hasNexus: boolean;
  lastNexusChangeAtMs?: number | null;
  busy: boolean;
  onToggle: () => void;
}) {
  const nowMs = useClockNowMs();
  const cooldownSec =
    lastNexusChangeAtMs != null && nowMs > 0
      ? Math.max(0, Math.ceil((lastNexusChangeAtMs + NEXUS_CHANGE_COOLDOWN_MS - nowMs) / 1000))
      : 0;
  const label = cooldownSec > 0 ? `Wait ${cooldownSec}s` : open ? "Close" : hasNexus ? "Change" : "Set";

  return (
    <Button variant="quiet" disabled={busy || cooldownSec > 0} onClick={onToggle}>
      {label}
    </Button>
  );
}

function ReadyModeControl({
  readyValue,
  readyBusy,
  lastReadyToggleAtMs,
  onChange,
}: {
  readyValue: "ON_TIME" | "CATCH_NEXT";
  readyBusy: boolean;
  lastReadyToggleAtMs?: number | null;
  onChange: (nextMode: "ON_TIME" | "CATCH_NEXT") => void;
}) {
  const nowMs = useClockNowMs();
  const readyCooldownSec =
    lastReadyToggleAtMs != null && nowMs > 0
      ? Math.max(0, Math.ceil((lastReadyToggleAtMs + READY_TOGGLE_COOLDOWN_MS - nowMs) / 1000))
      : 0;

  return (
    <div className={styles.checkinStack}>
      <div className={styles.checkinBar}>
        <SegmentedControl
          ariaLabel="Train readiness"
          disabled={readyBusy || readyCooldownSec > 0}
          value={readyValue}
          onChange={onChange}
          options={[
            { value: "ON_TIME", label: "On time" },
            { value: "CATCH_NEXT", label: "Catch next train" },
          ]}
        />
      </div>
      {readyCooldownSec > 0 ? (
        <p className="type-small tnum" style={{ color: "var(--text-2)" }}>
          Switch available in {readyCooldownSec}s
        </p>
      ) : (
        readyValue === "CATCH_NEXT" && (
          <p className="type-small" style={{ color: "var(--text-2)" }}>
            Switched to next train — switch back before the earlier train leaves
          </p>
        )
      )}
    </div>
  );
}

function PreviewLinksBar({
  currentCode,
  onTriggerAdjust,
}: {
  currentCode: string;
  onTriggerAdjust?: () => void;
}) {
  return (
    <section className={styles.previewBar} aria-label="Sync UI fixture switcher">
      <span className="type-small" style={{ color: "var(--text-3)" }}>
        Preview states
      </span>
      <div className={styles.previewChips}>
        {SYNC_PREVIEW_LINKS.map((item) => (
          <Link key={item.code} href={`/sync/${item.code}`}>
            <FilterChip selected={currentCode === item.code}>{item.label}</FilterChip>
          </Link>
        ))}
        {onTriggerAdjust && (
          <Button variant="quiet" onClick={onTriggerAdjust}>
            Replay time-shift highlight
          </Button>
        )}
      </div>
    </section>
  );
}
