"use client";

import type { StationId } from "@tidebound/bart-data";
import { toServiceClock, type SyncCarPosition, type SyncPadding } from "@tidebound/bart-math";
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
import { StationPicker } from "@/components/ui/StationPicker";
import { TextInput } from "@/components/ui/TextInput";
import {
  ApiError,
  cancelSyncChangeRequest,
  createSyncChangeRequest,
  createSyncSession,
  endSyncSession,
  getSyncSession,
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
import { getStationName } from "@/lib/bart-static";
import { formatClockTime, formatShareCode } from "@/lib/format";
import { useLiveData } from "@/lib/live-data";
import {
  MOCK_NOW_SEC,
  MOCK_SYNC_SESSIONS,
  SAMPLE_DATA_ONLY,
  SYNC_PREVIEW_LINKS,
} from "@/lib/mock-data";
import { readStoredSyncSession, writeStoredSyncSession } from "@/lib/offline-store";
import { useClockNowMs, useElapsedTickSec, usePreferences } from "@/lib/preferences";
import { getRealtimeSocket, subscribeSyncSession } from "@/lib/realtime";
import {
  detectPushEnvironment,
  registerSyncPush,
  unregisterSyncPush,
  type PushEnvironment,
} from "@/lib/push";
import { diffItineraryFields, pickLocalRiderPlan } from "@/lib/sync-perspective";
import { enqueueSyncProgress, flushSyncProgressQueue } from "@/lib/sync-progress-queue";
import {
  clearStoredRiderCredentials,
  readStoredRiderId,
  readStoredRiderToken,
  writeStoredRiderCredentials,
} from "@/lib/sync-storage";
import type { SyncSession } from "@/lib/types";
import { useSyncAvailabilityCheck } from "@/lib/use-sync-check";

import styles from "./SyncRoomView.module.css";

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
  const { showToast, setActiveSync, clearActiveSync } = usePreferences();
  const { reportSnapshot, offline, setOffline } = useLiveData();
  const elapsedTickSec = useElapsedTickSec();
  const nowMs = useClockNowMs();
  const [socketDisconnected, setSocketDisconnected] = useState(false);

  const normalized = code.trim().toUpperCase();
  const initialSession = SAMPLE_DATA_ONLY ? (MOCK_SYNC_SESSIONS[normalized] ?? null) : null;

  const [session, setSession] = useState<SyncSession | null>(initialSession);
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
  const [customReadyOpen, setCustomReadyOpen] = useState(false);
  const [customReadyTime, setCustomReadyTime] = useState("");
  const [carBusy, setCarBusy] = useState(false);
  const [returnBusy, setReturnBusy] = useState(false);

  // Join form for non-riders (supports joining 2..5 rider rooms in progress unless locked/full)
  const [joinOrigin, setJoinOrigin] = useState<StationId | null>("HAYW");
  const [joinName, setJoinName] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [isParticipant, setIsParticipant] = useState(SAMPLE_DATA_ONLY);
  const [watchOnly, setWatchOnly] = useState(false);
  const [syncPushEnv, setSyncPushEnv] = useState<PushEnvironment>("unsupported");
  const [syncPushActive, setSyncPushActive] = useState(false);

  // Inline self-edit & host/rider controls (Slice B)
  const [editingSelf, setEditingSelf] = useState(false);
  const [editOrigin, setEditOrigin] = useState<StationId | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [actionBusyRiderId, setActionBusyRiderId] = useState<string | null>(null);
  const [hostControlsOpen, setHostControlsOpen] = useState(false);
  const [hostDestInput, setHostDestInput] = useState<StationId | null>(null);
  const [hostBusy, setHostBusy] = useState(false);
  const [bufferModalOpen, setBufferModalOpen] = useState(false);
  const [bufferMinInput, setBufferMinInput] = useState("5");
  const [bufferMaxInput, setBufferMaxInput] = useState("8");
  const [bufferError, setBufferError] = useState<string | null>(null);
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestDest, setSuggestDest] = useState<StationId | null>(null);
  const [suggestBusy, setSuggestBusy] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);

  useEffect(() => {
    setSyncPushEnv(detectPushEnvironment());
  }, []);

  const isRecognizedRider = Boolean(
    session && myRiderId && session.riders.some((r) => r.id === myRiderId),
  );

  useEffect(() => {
    if (SAMPLE_DATA_ONLY || !isRecognizedRider || !session?.code) return;
    const env = detectPushEnvironment();
    setSyncPushEnv(env);
    if (
      env === "supported" &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      void registerSyncPush(normalized, myRiderId, { requestPermission: false }).then((ok) => {
        if (ok) setSyncPushActive(true);
      });
    }
  }, [isRecognizedRider, myRiderId, normalized, session?.code]);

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
    setWatchOnly(false);
    setEditingSelf(false);
    setHostControlsOpen(false);
    setBufferModalOpen(false);
    setConfirmEndOpen(false);
    setSuggestOpen(false);
    setCustomReadyOpen(false);
    setCustomReadyTime("");
    setIncomingNudgeFrom(null);
    setMyRiderId(storedRider);
    setMyRiderToken(storedToken);
    myRiderIdRef.current = storedRider;
    myRiderTokenRef.current = storedToken;
    if (hasFreshCache && cached) {
      setSession(cached);
      setIsParticipant(
        Boolean(storedRider && cached.riders.some((r) => r.id === storedRider)) ||
          cached.isLocked ||
          cached.riders.length >= 5,
      );
      setLoading(false);
    } else {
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
          writeStoredSyncSession(res.session);
          setSession((cur) => mergeByRevision(cur, res.session));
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
        reportSnapshot(res.snapshot);
        writeStoredSyncSession(res.session);
        setSession((cur) => mergeByRevision(cur, res.session));
        const recognized = Boolean(
          storedRider && res.session.riders.some((r) => r.id === storedRider),
        );
        if (recognized) {
          setActiveSync(res.session.code, res.session.expiresAtMs);
          replayOfflineQueue();
        } else if (storedRider) {
          clearActiveSync(normalized);
          clearStoredRiderCredentials(normalized);
          setMyRiderId(null);
          setMyRiderToken(null);
          myRiderIdRef.current = null;
          myRiderTokenRef.current = null;
        }
        setIsParticipant(recognized || res.session.isLocked || res.session.riders.length >= 5);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          const hadLocalRoom = Boolean(storedRider || readStoredSyncSession(normalized));
          clearActiveSync(normalized);
          clearStoredRiderCredentials(normalized);
          setExpiredRoom(hadLocalRoom);
          setSession(null);
          setLoading(false);
          return;
        }
        setOffline(true);
        const cached = readStoredSyncSession(normalized);
        if (cached) {
          setSession(cached);
          const recognized = Boolean(
            storedRider && cached.riders.some((r) => r.id === storedRider),
          );
          setIsParticipant(recognized || cached.isLocked || cached.riders.length >= 5);
        } else {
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
        writeStoredSyncSession(payload.session);
        setSession((cur) => mergeByRevision(cur, payload.session));
        setLoading(false);
      },
      onUpdate: (payload) => {
        if (cancelled) return;
        setSocketDisconnected(false);
        reportSnapshot(payload.snapshot);

        if (payload.event === "ROOM_ENDED") {
          clearActiveSync(normalized);
          clearStoredRiderCredentials(normalized);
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
              itinerary: payload.itinerary ?? payload.session.itinerary,
              changedFields: cur.changedFields,
            };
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
            planChanged: payload.planChanged,
            maxTimeShiftSec: payload.maxTimeShiftSec,
            changedFields,
          };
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
        const hadLocalRoom = Boolean(storedRider || readStoredSyncSession(normalized));
        clearActiveSync(normalized);
        clearStoredRiderCredentials(normalized);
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
        ? MOCK_NOW_SEC + elapsedTickSec
        : nowMs > 0
          ? toServiceClock(new Date(nowMs)).timeSec
          : null,
    [elapsedTickSec, nowMs],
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
      session.riders.length < 5,
  });

  const editAvailability = useSyncAvailabilityCheck({
    origin: editOrigin,
    destination: session?.destination,
    nexusHint: session?.nexusHint,
    enabled: !SAMPLE_DATA_ONLY && editingSelf && editOrigin !== null,
  });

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
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
      setEditingSelf(false);
      setTriggerKey((k) => k + 1);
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
        writeStoredSyncSession(res.session);
        setSession((cur) => mergeByRevision(cur, res.session!));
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
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
      showToast("Host transferred");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not transfer host.");
    } finally {
      setActionBusyRiderId(null);
    }
  };

  const handleHostSettings = async (patch: {
    destination?: StationId | null;
    padding?: SyncPadding;
    isLocked?: boolean;
  }) => {
    if (!myRiderToken) return;
    setHostBusy(true);
    try {
      const res = await updateSyncSession(normalized, myRiderToken, patch);
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
      setTriggerKey((k) => k + 1);
      if (patch.padding !== undefined) {
        setBufferModalOpen(false);
        setBufferError(null);
        showToast("Buffer updated");
      } else if (patch.isLocked !== undefined) {
        showToast(patch.isLocked ? "Room locked" : "Room unlocked");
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
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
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
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
      setTriggerKey((k) => k + 1);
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
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
      showToast("Suggestion canceled");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not cancel request.");
    } finally {
      setSuggestBusy(false);
    }
  };

  const handleEnableSyncPush = () => {
    void registerSyncPush(normalized, myRiderId, { requestPermission: true }).then((ok) => {
      setSyncPushEnv(detectPushEnvironment());
      if (ok) {
        setSyncPushActive(true);
        showToast("Background alerts enabled");
      } else {
        showToast("Could not enable background alerts");
      }
    });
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
      writeStoredRiderCredentials(normalized, joined.riderId, joined.riderToken);
      setActiveSync(joined.session.code, joined.session.expiresAtMs);
      setMyRiderId(joined.riderId);
      setMyRiderToken(joined.riderToken);
      setIsParticipant(true);
      setWatchOnly(false);
      if (joined.session.status === "WAITING" && joined.session.riders.length >= 2) {
        const planned = await planSyncSession(normalized, undefined, joined.riderToken);
        reportSnapshot(planned.snapshot);
        writeStoredSyncSession(planned.session);
        setSession((cur) => mergeByRevision(cur, planned.session));
      } else {
        reportSnapshot(joined.snapshot);
        writeStoredSyncSession(joined.session);
        setSession((cur) => mergeByRevision(cur, joined.session));
      }
      setTriggerKey((k) => k + 1);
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
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
      setIncomingNudgeFrom(null);
      setTriggerKey((k) => k + 1);
    } catch (err) {
      if (!(err instanceof ApiError) || offline) {
        enqueueSyncProgress({ code: normalized, riderId: myRider.id, action, tripId });
        showToast("Saved offline — will sync when signal returns");
      } else {
        showToast(err.message);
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
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
      showToast("Nudge sent");
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not nudge rider.");
    } finally {
      setNudgeBusyRiderId(null);
    }
  };

  const getCurrentClockSec = (): number => {
    if (SAMPLE_DATA_ONLY) return MOCK_NOW_SEC + elapsedTickSec;
    return toServiceClock(new Date(nowMs > 0 ? nowMs : Date.now())).timeSec;
  };

  const handleReadyTime = async (earliestDepartureSec: number | null, toastText: string) => {
    if (!myRider || !myRiderToken || SAMPLE_DATA_ONLY) return;
    const isTransferLegWait =
      (myRider.activeLegIndex ?? 0) > 0 && Boolean(activeLeg?.originStationId);
    setReadyBusy(true);
    try {
      const res = await updateSyncRider(normalized, myRider.id, myRiderToken, {
        ...(isTransferLegWait ? { origin: activeLeg!.originStationId } : {}),
        earliestDepartureSec,
      });
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
      setCustomReadyOpen(false);
      setTriggerKey((k) => k + 1);
      showToast(toastText);
    } catch (err) {
      showToast(err instanceof ApiError ? err.message : "Could not update ready time.");
    } finally {
      setReadyBusy(false);
    }
  };

  function formatClockSecToInput(clockSec: number): string {
    const daySec = ((Math.floor(clockSec) % 86_400) + 86_400) % 86_400;
    const hh = String(Math.floor(daySec / 3600)).padStart(2, "0");
    const mm = String(Math.floor((daySec % 3600) / 60)).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  const handleCustomReadySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const match = /^(\d{2}):(\d{2})$/.exec(customReadyTime.trim());
    if (!match) return;
    const hh = Number(match[1]);
    const mm = Number(match[2]);
    const nowSec = getCurrentClockSec();
    let targetSec = hh * 3600 + mm * 60;
    if (targetSec < nowSec && hh < 3 && nowSec >= 12 * 3600) {
      targetSec += 86_400;
    }
    if (targetSec < nowSec) {
      showToast("Pick a time later than now");
      return;
    }
    void handleReadyTime(targetSec, `Ready at ${formatClockTime(targetSec)}`);
  };

  const handleSelectCar = async (nextCar: SyncCarPosition | null) => {
    if (!myRider || !myRiderToken || SAMPLE_DATA_ONLY) return;
    setCarBusy(true);
    try {
      const res = await updateSyncRider(normalized, myRider.id, myRiderToken, {
        carPosition: nextCar,
      });
      reportSnapshot(res.snapshot);
      writeStoredSyncSession(res.session);
      setSession((cur) => mergeByRevision(cur, res.session));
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
      writeStoredRiderCredentials(created.session.code, created.riderId, created.riderToken);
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
      reportSnapshot(res.snapshot);
      setSession((cur) => ({
        ...res.session,
        changedFields: diffItineraryFields(cur?.itinerary, res.session.itinerary, myRiderId),
      }));
      setTriggerKey((k) => k + 1);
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

  // Non-rider visiting an open link `/sync/W8T2N9` -> join panel pre-filled (works even if room already planned for 2..4 riders)
  if (!isParticipant && !watchOnly && !session.isLocked && session.riders.length < 5) {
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
                session.riders.length >= 5 ||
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
            onFindNewPlan={handleFindNewPlan}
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
            returnBusy={returnBusy}
          />

          {session.lastChangeSummary && (
            <p className="type-small" style={{ color: "var(--text-2)" }}>
              {session.lastChangeSummary}
            </p>
          )}

          {incomingNudgeFrom && myRider && (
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
            nowMs > 0 &&
            nowMs <= myRider.undoDeadlineMs && (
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
                  : `Get off at the next station and take the opposite-direction train back toward ${getStationName(session.destination ?? session.itinerary?.meetStationId ?? myRider.origin)}.`}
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
            (!myRider.undoDeadlineMs || nowMs === 0 || nowMs <= myRider.undoDeadlineMs) && (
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
                  : session.riders.length >= 5
                    ? "Room is full (5/5 riders · read-only view)."
                    : "Viewing live sync."}
              </p>
              {!session.isLocked && session.riders.length < 5 && (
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

          {(showCountdown || activeItinerary) && (
            <div className={styles.planCard}>
              {showCountdown && countdownState && (
                <div className={`${styles.planCardSection} ${styles.planCardCountdown}`}>
                  <SyncCountdown
                    label={countdownState.label}
                    minutes={countdownState.minutes}
                    headlineOverride={countdownState.headlineOverride}
                    subtitle={countdownState.subtitle}
                    changed={Boolean(session.changedFields?.departureTime)}
                    changeTriggerKey={triggerKey}
                  />
                </div>
              )}

              {activeItinerary && (
                <div className={styles.planCardSection}>
                  {session.status === "BROKEN" && session.brokenReplacementItinerary && (
                    <p className={`type-small-strong ${styles.replacementHeading}`}>New plan</p>
                  )}
                  <MergeDiagram
                    itinerary={activeItinerary}
                    riderNames={session.riders.map((r) => r.label || r.id)}
                    localRiderId={myRiderId}
                    localProgress={myRider?.progress}
                    localActiveLegIndex={myRider?.activeLegIndex ?? 0}
                    changedFields={session.changedFields}
                    changeTriggerKey={triggerKey}
                  />
                </div>
              )}

              {isRecognizedRider &&
                myRider &&
                !SAMPLE_DATA_ONLY &&
                session.status !== "COMPLETED" &&
                session.status !== "NO_SERVICE_REMAINING" && (
                  <div className={`${styles.planCardSection} ${styles.checkinSection}`}>
                    {activeDisplayLeg &&
                      (myRider.progress === "BOARDING_PROMPT" ||
                        ((!myRider.progress || myRider.progress === "WAITING") &&
                          boardInMinutes !== null &&
                          boardInMinutes <= (displayLegIdx > 0 ? 10 : 15))) && (
                        <div className={styles.checkinStack}>
                          {displayLegIdx > 0 && (
                            <p className="type-small-strong" style={{ color: "var(--text-1)" }}>
                              Transfer at {getStationName(activeDisplayLeg.originStationId)} ·
                              Platform {activeDisplayLeg.originPlatformCode} at{" "}
                              {formatClockTime(activeDisplayLeg.departureSec)} — did you board?
                            </p>
                          )}
                          <div className={styles.checkinBar}>
                            <Button
                              variant="primary"
                              disabled={progressBusy}
                              onClick={() =>
                                void handleProgressAction("BOARDED", activeDisplayLeg.tripId)
                              }
                            >
                              Boarded
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={progressBusy}
                              onClick={() =>
                                void handleProgressAction("MISSED", activeDisplayLeg.tripId)
                              }
                            >
                              Missed
                            </Button>
                          </div>
                        </div>
                      )}

                    {(myRider.progress === "BOARDED" ||
                      (myRider.progress === "ARRIVAL_PROMPT" &&
                        Boolean(myRider.boardedTripId))) && (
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
                            <span
                              className="type-small-strong"
                              style={{ color: "var(--signal-fine)" }}
                            >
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
                          {myRider.boardedTripId && (
                            <Button
                              variant={
                                myRider.progress === "ARRIVAL_PROMPT" ? "secondary" : "quiet"
                              }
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
                                  Array.from({ length: carLength }, (_, i) => i + 1).map(
                                    (carNum) => (
                                      <option key={carNum} value={`car:${carNum}`}>
                                        {`#${carNum}`}
                                      </option>
                                    ),
                                  )}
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

                    {(!myRider.progress ||
                      myRider.progress === "WAITING" ||
                      myRider.progress === "BOARDING_PROMPT") && (
                      <div className={styles.checkinStack}>
                        <div
                          className={styles.chipRow}
                          role="group"
                          aria-label="When are you ready"
                        >
                          <span className="type-small" style={{ color: "var(--text-2)" }}>
                            Ready:
                          </span>
                          <FilterChip
                            selected={myRider.earliestDepartureSec === undefined}
                            disabled={readyBusy}
                            onClick={() => void handleReadyTime(null, "Ready now")}
                          >
                            Now
                          </FilterChip>
                          <FilterChip
                            selected={false}
                            disabled={readyBusy}
                            onClick={() =>
                              void handleReadyTime(
                                getCurrentClockSec() + 5 * 60,
                                "Delayed readiness +5 min",
                              )
                            }
                          >
                            +5m
                          </FilterChip>
                          <FilterChip
                            selected={false}
                            disabled={readyBusy}
                            onClick={() =>
                              void handleReadyTime(
                                getCurrentClockSec() + 10 * 60,
                                "Delayed readiness +10 min",
                              )
                            }
                          >
                            +10m
                          </FilterChip>
                          <FilterChip
                            selected={customReadyOpen}
                            disabled={readyBusy}
                            onClick={() => {
                              const nextOpen = !customReadyOpen;
                              if (nextOpen && !customReadyTime) {
                                setCustomReadyTime(
                                  formatClockSecToInput(getCurrentClockSec() + 15 * 60),
                                );
                              }
                              setCustomReadyOpen(nextOpen);
                            }}
                          >
                            Custom
                          </FilterChip>
                          {(!myRider.progress || myRider.progress === "WAITING") &&
                            activeDisplayLeg &&
                            boardInMinutes !== null &&
                            boardInMinutes > 5 && (
                              <Button
                                variant="quiet"
                                disabled={readyBusy}
                                onClick={() =>
                                  void handleReadyTime(
                                    activeDisplayLeg.departureSec + 1,
                                    "Skipped to next train",
                                  )
                                }
                              >
                                Skip this train
                              </Button>
                            )}
                        </div>
                        {customReadyOpen && (
                          <form
                            onSubmit={handleCustomReadySubmit}
                            className={styles.customTimeForm}
                          >
                            <input
                              type="time"
                              className={`${styles.timeInput} tnum`}
                              aria-label="Custom ready time"
                              value={customReadyTime}
                              onChange={(e) => setCustomReadyTime(e.target.value)}
                              required
                            />
                            <Button
                              type="submit"
                              variant="secondary"
                              disabled={readyBusy || !customReadyTime}
                            >
                              Apply
                            </Button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>
                )}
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
              nowMs={nowMs}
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

            <dl className={styles.tripDetails}>
              <div className={styles.detailRow}>
                <dt className="type-small" style={{ color: "var(--text-2)" }}>
                  Going to
                </dt>
                <dd className="type-small-strong" style={{ margin: 0 }}>
                  {session.destination
                    ? getStationName(session.destination)
                    : "Meet on train / station"}
                </dd>
              </div>
              <div className={styles.detailRow}>
                <dt className="type-small" style={{ color: "var(--text-2)" }}>
                  Buffer
                </dt>
                <dd className="type-small-strong tnum" style={{ margin: 0 }}>
                  {session.padding.minMinutes}–{session.padding.maxMinutes} min
                </dd>
              </div>
            </dl>
          </div>

          {isHost && myRiderToken && !SAMPLE_DATA_ONLY && (
            <div className={styles.controlCard}>
              <div className={styles.rightActions}>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setHostDestInput(session.destination ?? null);
                    setHostControlsOpen((o) => !o);
                  }}
                >
                  Change destination
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setBufferMinInput(String(session.padding.minMinutes));
                    setBufferMaxInput(String(session.padding.maxMinutes));
                    setBufferError(null);
                    setBufferModalOpen(true);
                  }}
                >
                  Change buffer
                </Button>
                <Button
                  variant="secondary"
                  disabled={hostBusy}
                  onClick={() => void handleHostSettings({ isLocked: !session.isLocked })}
                >
                  {session.isLocked ? "Unlock room" : "Lock room"}
                </Button>
              </div>

              {hostControlsOpen && (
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
            </div>
          )}

          {!isHost && isRecognizedRider && myRiderToken && !SAMPLE_DATA_ONLY && (
            <div className={styles.controlCard}>
              <Button
                variant="secondary"
                onClick={() => {
                  setSuggestDest(session.destination ?? null);
                  setSuggestOpen((o) => !o);
                }}
              >
                Suggest destination
              </Button>
              {suggestOpen && (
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
            </div>
          )}

          <div className={styles.rightActions}>
            {SAMPLE_DATA_ONLY && session.status === "WAITING" && (
              <Button variant="secondary" onClick={() => setIsParticipant(false)}>
                Preview friend join screen
              </Button>
            )}
            {!SAMPLE_DATA_ONLY &&
              (syncPushActive ? (
                <span className="type-small" style={{ color: "var(--text-2)" }}>
                  Background alerts on
                </span>
              ) : syncPushEnv === "supported" ? (
                <Button variant="secondary" onClick={handleEnableSyncPush}>
                  Enable background alerts
                </Button>
              ) : syncPushEnv === "ios-install-required" ? (
                <span className="type-small" style={{ color: "var(--text-3)" }}>
                  Add to Home Screen for iOS background alerts.
                </span>
              ) : null)}
            {isRecognizedRider && (
              <Button
                variant="secondary"
                disabled={leaveBusy}
                onClick={() => void handleLeaveSync()}
              >
                {leaveBusy ? "Leaving..." : "Leave sync"}
              </Button>
            )}
            {isHost &&
              myRiderToken &&
              !SAMPLE_DATA_ONLY &&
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
        </aside>
      </div>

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
