"use client";

import type { StationId } from "@baybound/bart-data";
import { ERROR_COPY, STORAGE_KEYS } from "@baybound/bart-ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { MergeDiagram } from "@/components/transit/MergeDiagram";
import {
  RiderList,
  ShareCard,
  SyncCountdown,
  SyncStatusBanner,
} from "@/components/transit/SyncComponents";
import { Button } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChip";
import { StationPicker } from "@/components/ui/StationPicker";
import { TextInput } from "@/components/ui/TextInput";
import { getStationName } from "@/lib/bart-static";
import { formatShareCode } from "@/lib/format";
import { MOCK_NOW_SEC, MOCK_SYNC_SESSIONS, SYNC_PREVIEW_LINKS } from "@/lib/mock-data";
import { useElapsedTickSec, usePreferences } from "@/lib/preferences";
import type { SyncSession } from "@/lib/types";

import styles from "./SyncRoomView.module.css";

export function SyncRoomView({ code }: { code: string }) {
  const router = useRouter();
  const { showToast } = usePreferences();
  const elapsedTickSec = useElapsedTickSec();

  const normalized = code.trim().toUpperCase();
  const initialSession = MOCK_SYNC_SESSIONS[normalized] ?? null;

  const [session, setSession] = useState<SyncSession | null>(initialSession);
  const [triggerKey, setTriggerKey] = useState(0);

  // Join form for non-riders or expired/unknown code fallback
  const [joinOrigin, setJoinOrigin] = useState<StationId | null>("HAYW");
  const [joinName, setJoinName] = useState("");
  const [isParticipant, setIsParticipant] = useState(true);

  useEffect(() => {
    setSession(MOCK_SYNC_SESSIONS[normalized] ?? null);
    setTriggerKey((k) => k + 1);
  }, [normalized]);

  // Mirror state in document.title (DESIGN.md §10.8).
  useEffect(() => {
    if (!session) {
      document.title = `Sync ${formatShareCode(normalized)} | Baybound`;
      return;
    }
    const firstRider = session.itinerary?.riders[0];
    const mins = firstRider
      ? Math.max(1, Math.round((firstRider.departureSec - (MOCK_NOW_SEC + elapsedTickSec)) / 60))
      : null;

    if (session.status === "WAITING") {
      document.title = "Waiting for your friend | Baybound";
    } else if (session.status === "SYNC_OK" && mins !== null) {
      document.title = `In sync, board in ${mins} min | Baybound`;
    } else if (session.status === "ADJUSTED" && mins !== null) {
      document.title = `Plan updated, board in ${mins} min | Baybound`;
    } else if (session.status === "BROKEN") {
      document.title = "Plan no longer works | Baybound";
    }
  }, [elapsedTickSec, normalized, session]);

  const handleLeaveSync = () => {
    try {
      const stored = JSON.parse(
        window.localStorage.getItem(STORAGE_KEYS.syncRiders) ?? "{}",
      ) as Record<string, string>;
      delete stored[normalized];
      window.localStorage.setItem(STORAGE_KEYS.syncRiders, JSON.stringify(stored));
    } catch {
      // Ignore
    }
    showToast("Left sync");
    router.push("/sync");
  };

  const handleJoinRoom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinOrigin) return;
    setIsParticipant(true);
    // Joiner's client calls plan right away -> move directly to synced state.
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
  };

  const handleFindNewPlan = () => {
    const recovered = MOCK_SYNC_SESSIONS["A4D9R3"]!;
    setSession({
      ...recovered,
      code: normalized,
      status: "SYNC_OK",
      changedFields: { departureTime: true, meetTime: true },
    });
    setTriggerKey((k) => k + 1);
    showToast("New plan ready");
  };

  const boardInMinutes = useMemo(() => {
    const firstRider = session?.itinerary?.riders[0];
    if (!firstRider) return null;
    return Math.max(
      1,
      Math.round((firstRider.departureSec - (MOCK_NOW_SEC + elapsedTickSec)) / 60),
    );
  }, [elapsedTickSec, session]);

  // Unknown or expired code (§11.7)
  if (!session) {
    return (
      <div className={`container ${styles.page}`}>
        <div className={styles.expiredBox}>
          <h1 className="type-title">Sync unavailable</h1>
          <p className="type-body" style={{ color: "var(--text-2)" }}>
            {ERROR_COPY.invalidOrExpiredSyncCode}
          </p>
        </div>

        <form onSubmit={handleJoinRoom} className={styles.joinFallbackCard}>
          <h2 className="type-heading">Start or join with a different code</h2>
          <StationPicker
            label="Your station"
            value={joinOrigin}
            onSelect={(id) => setJoinOrigin(id)}
          />
          <TextInput
            label="Your name"
            placeholder="Shown to your friend"
            value={joinName}
            onChange={(e) => setJoinName(e.target.value)}
          />
          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <Link href="/sync" className="type-small-strong hairline-link">
              Go to Train Sync
            </Link>
          </div>
        </form>

        <PreviewLinksBar currentCode={normalized} />
      </div>
    );
  }

  // Non-rider visiting a waiting link `/sync/W8T2N9` -> join panel pre-filled (§11.2 #2)
  if (!isParticipant && session.status === "WAITING") {
    return (
      <div className={`container ${styles.page}`}>
        <h1 className="type-title">Join sync {formatShareCode(session.code)}</h1>
        <form onSubmit={handleJoinRoom} className={styles.joinFallbackCard}>
          <StationPicker
            label="Your station"
            value={joinOrigin}
            onSelect={(id) => setJoinOrigin(id)}
          />
          <TextInput
            label="Your name"
            placeholder="Shown to your friend"
            value={joinName}
            onChange={(e) => setJoinName(e.target.value)}
          />
          <div>
            <Button type="submit" variant="primary" mobileLarge>
              Join
            </Button>
          </div>
        </form>
      </div>
    );
  }

  const firstRider = session.itinerary?.riders[0];
  const firstLeg = firstRider?.legs[0];
  const riderJoinedCount = session.riders.length;
  const activeItinerary =
    session.status === "BROKEN" && session.brokenReplacementItinerary
      ? session.brokenReplacementItinerary
      : session.itinerary;

  return (
    <div className={`container ${styles.page}`}>
      <h1 className="sr-only">Train Sync {formatShareCode(session.code)}</h1>

      <div className={styles.layoutGrid}>
        {/* Left 7 columns */}
        <div className={styles.leftCol}>
          <SyncStatusBanner session={session} onFindNewPlan={handleFindNewPlan} />

          {session.status === "WAITING" && (
            <div className={styles.waitingShareMobile}>
              <ShareCard code={session.code} expiresAtMs={session.expiresAtMs} />
            </div>
          )}

          {firstRider && firstLeg && boardInMinutes !== null && session.status !== "WAITING" && (
            <SyncCountdown
              minutes={boardInMinutes}
              stationName={getStationName(firstRider.origin)}
              platformCode={firstLeg.originPlatformCode}
              changed={Boolean(session.changedFields?.departureTime)}
              changeTriggerKey={triggerKey}
            />
          )}

          {session.status === "BROKEN" && session.brokenReplacementItinerary && (
            <p className="type-small-strong" style={{ color: "var(--text-1)" }}>
              New plan
            </p>
          )}

          {activeItinerary && (
            <div className={styles.diagramCard}>
              <MergeDiagram
                itinerary={activeItinerary}
                riderNames={[
                  session.riders[0]?.label || "You",
                  session.riders[1]?.label || "Your friend",
                ]}
                changedFields={session.changedFields}
                changeTriggerKey={triggerKey}
              />
            </div>
          )}
        </div>

        {/* Right 5 columns */}
        <aside className={styles.rightCol} aria-label="Sync details">
          <ShareCard
            code={session.code}
            expiresAtMs={session.expiresAtMs}
            collapsed={riderJoinedCount >= 2}
          />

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
            {session.status === "WAITING" && (
              <Button variant="secondary" onClick={() => setIsParticipant(false)}>
                Preview friend join screen
              </Button>
            )}
            <Button variant="quiet" onClick={handleLeaveSync}>
              Leave sync
            </Button>
          </div>
        </aside>
      </div>

      <PreviewLinksBar
        currentCode={normalized}
        onTriggerAdjust={() => {
          const adj = MOCK_SYNC_SESSIONS["A4D9R3"]!;
          setSession({ ...adj, code: normalized });
          setTriggerKey((k) => k + 1);
        }}
      />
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
