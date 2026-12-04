"use client";

import type { StationId } from "@tidebound/bart-data";
import { toServiceClock, type SyncAvailabilityResult } from "@tidebound/bart-math";
import { ERROR_COPY } from "@tidebound/bart-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { MergeDiagram } from "@/components/transit/MergeDiagram";
import {
  RiderList,
  ShareCard,
  SyncAvailabilityNotice,
  SyncCountdown,
  SyncRoomPreviewCard,
  SyncStatusBanner,
} from "@/components/transit/SyncComponents";
import { Button } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChip";
import { StationPicker } from "@/components/ui/StationPicker";
import { TextInput } from "@/components/ui/TextInput";
import {
  ApiError,
  checkSyncAvailability,
  getSyncSession,
  joinSyncSession,
  planSyncSession,
} from "@/lib/api";
import { getStationName } from "@/lib/bart-static";
import { formatShareCode } from "@/lib/format";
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
import { clearStoredRiderId, readStoredRiderId, writeStoredRiderId } from "@/lib/sync-storage";
import type { SyncSession } from "@/lib/types";

import styles from "./SyncRoomView.module.css";

export function SyncRoomView({ code }: { code: string }) {
  const router = useRouter();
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
  const myRiderIdRef = useRef<string | null>(null);
  myRiderIdRef.current = myRiderId;
  const [triggerKey, setTriggerKey] = useState(0);

  // Join form for non-riders or expired/unknown code fallback
  const [joinOrigin, setJoinOrigin] = useState<StationId | null>("HAYW");
  const [joinName, setJoinName] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinAvailability, setJoinAvailability] = useState<SyncAvailabilityResult | null>(null);
  const [isParticipant, setIsParticipant] = useState(SAMPLE_DATA_ONLY);
  const [syncPushEnv, setSyncPushEnv] = useState<PushEnvironment>("unsupported");
  const [syncPushActive, setSyncPushActive] = useState(false);

  useEffect(() => {
    setSyncPushEnv(detectPushEnvironment());
  }, []);

  useEffect(() => {
    if (SAMPLE_DATA_ONLY || !isParticipant || !session) return;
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
  }, [isParticipant, myRiderId, normalized, session]);

  useEffect(() => {
    if (SAMPLE_DATA_ONLY) {
      setSession(MOCK_SYNC_SESSIONS[normalized] ?? null);
      setLoading(false);
      setIsParticipant(true);
      setTriggerKey((k) => k + 1);
      return;
    }

    const storedRider = readStoredRiderId(normalized);
    setMyRiderId(storedRider);
    myRiderIdRef.current = storedRider;
    setLoading(true);
    setJoinError(null);

    let cancelled = false;
    const controller = new AbortController();

    void getSyncSession(normalized, { signal: controller.signal })
      .then((res) => {
        if (cancelled) return;
        reportSnapshot(res.snapshot);
        writeStoredSyncSession(res.session);
        setSession(res.session);
        const recognized = Boolean(
          storedRider && res.session.riders.some((r) => r.id === storedRider),
        );
        if (recognized) {
          setActiveSync(res.session.code, res.session.expiresAtMs);
        }
        setIsParticipant(recognized || res.session.status !== "WAITING");
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) {
          clearActiveSync(normalized);
          clearStoredRiderId(normalized);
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
          setIsParticipant(recognized || cached.status !== "WAITING");
        } else {
          setSession(null);
        }
        setLoading(false);
      });

    const socket = getRealtimeSocket();
    const onDisconnect = () => setSocketDisconnected(true);
    const onConnect = () => setSocketDisconnected(false);
    socket?.on("disconnect", onDisconnect);
    socket?.on("connect_error", onDisconnect);
    socket?.on("connect", onConnect);

    const unsub = subscribeSyncSession(normalized, {
      onState: (payload) => {
        if (cancelled) return;
        setSocketDisconnected(false);
        reportSnapshot(payload.snapshot);
        writeStoredSyncSession(payload.session);
        setSession((cur) => {
          if (
            cur &&
            cur.updatedAtMs === payload.session.updatedAtMs &&
            cur.status === payload.session.status
          ) {
            return cur;
          }
          return payload.session;
        });
        setLoading(false);
      },
      onUpdate: (payload) => {
        if (cancelled) return;
        setSocketDisconnected(false);
        reportSnapshot(payload.snapshot);

        // DESIGN.md §10.8: quiet ADJUSTED suppression under 60s when the plan itself didn't change.
        if (
          payload.event === "ADJUSTED" &&
          !payload.planChanged &&
          (payload.maxTimeShiftSec ?? 0) < 60
        ) {
          setSession((cur) => {
            if (!cur) return payload.session;
            const next = {
              ...cur,
              updatedAtMs: payload.session.updatedAtMs,
              lastSnapshotVersion: payload.session.lastSnapshotVersion,
              itinerary: payload.itinerary ?? payload.session.itinerary,
            };
            writeStoredSyncSession(next);
            return next;
          });
          return;
        }

        if (payload.event === "BROKEN") {
          setSession((cur) => {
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
          const changedFields = diffItineraryFields(
            cur?.itinerary,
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
        setTriggerKey((k) => k + 1);
      },
      onError: () => {
        if (cancelled) return;
        clearActiveSync(normalized);
        clearStoredRiderId(normalized);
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
      unsub();
    };
  }, [clearActiveSync, normalized, reportSnapshot, setActiveSync, setOffline]);

  const activeItinerary = useMemo(
    () =>
      session?.status === "BROKEN" && session.brokenReplacementItinerary
        ? session.brokenReplacementItinerary
        : (session?.itinerary ?? null),
    [session],
  );

  const localRiderPlan = useMemo(
    () => pickLocalRiderPlan(activeItinerary, myRiderId),
    [activeItinerary, myRiderId],
  );

  const boardInMinutes = useMemo(() => {
    if (!localRiderPlan) return null;
    const nowSec = SAMPLE_DATA_ONLY
      ? MOCK_NOW_SEC + elapsedTickSec
      : nowMs > 0
        ? toServiceClock(new Date(nowMs)).timeSec
        : null;
    if (nowSec === null) return null;
    return Math.max(1, Math.round((localRiderPlan.departureSec - nowSec) / 60));
  }, [elapsedTickSec, localRiderPlan, nowMs]);

  // Mirror state in document.title (DESIGN.md §10.8).
  useEffect(() => {
    if (
      SAMPLE_DATA_ONLY ||
      isParticipant ||
      !session ||
      session.status !== "WAITING" ||
      !joinOrigin
    ) {
      setJoinAvailability(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void checkSyncAvailability({
        origin: joinOrigin,
        code: normalized,
        signal: controller.signal,
      })
        .then((res) => setJoinAvailability({ canProceed: res.canProceed, issues: res.issues }))
        .catch(() => {});
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isParticipant, joinOrigin, normalized, session]);

  useEffect(() => {
    if (!session) {
      document.title = `Sync ${formatShareCode(normalized)} | Tidebound`;
      return;
    }

    if (session.status === "WAITING") {
      document.title = "Waiting for your friend | Tidebound";
    } else if (session.status === "SYNC_OK" && boardInMinutes !== null) {
      document.title = `In sync, board in ${boardInMinutes} min | Tidebound`;
    } else if (session.status === "ADJUSTED" && boardInMinutes !== null) {
      document.title = `Plan updated, board in ${boardInMinutes} min | Tidebound`;
    } else if (session.status === "NO_SERVICE") {
      document.title = "No service right now | Tidebound";
    } else if (session.status === "BROKEN") {
      document.title = "Plan no longer works | Tidebound";
    }
  }, [boardInMinutes, normalized, session]);

  const handleLeaveSync = () => {
    if (!SAMPLE_DATA_ONLY) {
      void unregisterSyncPush(normalized);
    }
    clearStoredRiderId(normalized);
    clearActiveSync(normalized);
    showToast("Left sync");
    router.push("/sync");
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
      writeStoredRiderId(normalized, joined.riderId);
      setActiveSync(joined.session.code, joined.session.expiresAtMs);
      setMyRiderId(joined.riderId);
      setIsParticipant(true);
      const planned = await planSyncSession(normalized);
      reportSnapshot(planned.snapshot);
      setSession(planned.session);
      setTriggerKey((k) => k + 1);
      showToast("Joined");
    } catch (err) {
      setJoinError(err instanceof ApiError ? err.message : "Could not join sync session.");
    } finally {
      setJoinBusy(false);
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
      const res = await planSyncSession(normalized);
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

  // Unknown or expired code (§11.7)
  if (!session) {
    return (
      <div className={`container ${styles.page}`}>
        <div className={styles.expiredBox}>
          <h1 className="type-title">Sync unavailable</h1>
          <p className="type-body" style={{ color: "var(--text-2)" }}>
            {ERROR_COPY.invalidOrExpiredSyncCode}
          </p>
          <div>
            <Link href="/sync" className="type-small-strong hairline-link">
              Go to Train Sync
            </Link>
          </div>
        </div>

        {SAMPLE_DATA_ONLY && <PreviewLinksBar currentCode={normalized} />}
      </div>
    );
  }

  // Non-rider visiting a waiting link `/sync/W8T2N9` -> join panel pre-filled (§11.2 #2)
  if (!isParticipant && session.status === "WAITING") {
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
            placeholder="Shown to your friend"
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
          <div>
            <Button
              type="submit"
              variant="primary"
              mobileLarge
              disabled={
                joinBusy ||
                session.riders.length >= 4 ||
                (joinAvailability !== null && !joinAvailability.canProceed)
              }
            >
              {joinBusy ? "Joining..." : "Join"}
            </Button>
          </div>
        </form>
      </div>
    );
  }

  const displayRider = localRiderPlan ?? activeItinerary?.riders[0];
  const firstLeg = displayRider?.legs[0];
  const riderJoinedCount = session.riders.length;
  const showCountdown =
    Boolean(displayRider && firstLeg && boardInMinutes !== null) && session.status !== "WAITING";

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
          />

          {(offline || socketDisconnected) && (
            <p className="type-small" style={{ color: "var(--text-2)" }}>
              You&apos;ll get the other rider&apos;s updates when you&apos;re back online.
            </p>
          )}

          {session.status === "WAITING" && (
            <div className={styles.waitingShareMobile}>
              <ShareCard code={session.code} expiresAtMs={session.expiresAtMs} />
            </div>
          )}

          {(showCountdown || activeItinerary) && (
            <div className={styles.planCard}>
              {showCountdown && displayRider && firstLeg && boardInMinutes !== null && (
                <div className={`${styles.planCardSection} ${styles.planCardCountdown}`}>
                  <SyncCountdown
                    minutes={boardInMinutes}
                    stationName={getStationName(displayRider.origin)}
                    platformCode={firstLeg.originPlatformCode}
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
                    riderNames={[
                      session.riders[0]?.label || "You",
                      session.riders[1]?.label || "Your friend",
                    ]}
                    localRiderId={myRiderId}
                    changedFields={session.changedFields}
                    changeTriggerKey={triggerKey}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right 5 columns */}
        <aside className={styles.rightCol} aria-label="Sync details">
          <div className={session.status === "WAITING" ? styles.waitingShareDesktop : undefined}>
            <ShareCard
              code={session.code}
              expiresAtMs={session.expiresAtMs}
              collapsed={riderJoinedCount >= 2}
            />
          </div>

          <div className={styles.metaCard}>
            <RiderList session={session} />

            {(session.destination || session.padding) && (
              <dl className={styles.tripDetails}>
                {session.destination && (
                  <div className={styles.detailRow}>
                    <dt className="type-small" style={{ color: "var(--text-2)" }}>
                      Going to
                    </dt>
                    <dd className="type-small-strong" style={{ margin: 0 }}>
                      {getStationName(session.destination)}
                    </dd>
                  </div>
                )}
                <div className={styles.detailRow}>
                  <dt className="type-small" style={{ color: "var(--text-2)" }}>
                    Buffer
                  </dt>
                  <dd className="type-small-strong tnum" style={{ margin: 0 }}>
                    {session.padding.minMinutes}–{session.padding.maxMinutes} min
                  </dd>
                </div>
              </dl>
            )}
          </div>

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
            <Button variant="secondary" onClick={handleLeaveSync}>
              Leave sync
            </Button>
          </div>
        </aside>
      </div>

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
