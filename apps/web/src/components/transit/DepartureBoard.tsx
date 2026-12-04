"use client";

import type { StationId } from "@tidebound/bart-data";
import { toServiceClock } from "@tidebound/bart-math";
import { EMPTY_COPY } from "@tidebound/bart-ui";
import { Accessibility } from "lucide-react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/Button";
import { LineTag } from "@/components/ui/LineTag";
import { RollingDigits } from "@/components/ui/RollingDigits";
import { getStationName, lineById } from "@/lib/bart-static";
import { formatDelay, formatOfflineEstimateNote } from "@/lib/format";
import { useLiveData, useLiveDepartures } from "@/lib/live-data";
import { buildFollowTrainMapHref } from "@/lib/map-url";
import { MOCK_NOW_SEC, SAMPLE_DATA_ONLY } from "@/lib/mock-data";
import { useHydratedReducedMotion } from "@/lib/motion";
import { useClockNowMs, useElapsedTickSec } from "@/lib/preferences";
import type { EnrichedDeparture } from "@/lib/types";

import styles from "./DepartureBoard.module.css";

export interface DepartureBoardProps {
  stationId: StationId;
  compact?: boolean;
  embedded?: boolean;
  departures?: readonly EnrichedDeparture[];
  loading?: boolean;
  onSelectTrain?: (tripId: string) => void;
}

interface PlatformGroup {
  platformCode: string;
  direction: string;
  rows: EnrichedDeparture[];
}

export function DepartureBoard({
  stationId,
  compact = false,
  embedded = false,
  departures,
  loading = false,
  onSelectTrain,
}: DepartureBoardProps) {
  const { alerts: liveAlerts, snapshot } = useLiveData();
  const elapsedTickSec = useElapsedTickSec();
  const nowMs = useClockNowMs();
  const reduced = useHydratedReducedMotion();
  const [expandedPlatforms, setExpandedPlatforms] = useState<Record<string, boolean>>({});

  const live = useLiveDepartures(stationId, { enabled: departures === undefined });
  const rows = departures ?? live.departures;
  const effectiveLoading =
    loading || (departures === undefined && (live.loading || !live.hasLoaded));
  const effectiveAlerts = departures === undefined ? live.alerts : liveAlerts;

  const elevatorAlerts = useMemo(
    () =>
      effectiveAlerts.filter(
        (a) => a.source === "elevator" && a.affectedStationIds.includes(stationId),
      ),
    [effectiveAlerts, stationId],
  );

  const platforms = useMemo<PlatformGroup[]>(() => {
    const map = new Map<string, PlatformGroup>();
    for (const dep of rows) {
      const key = `${dep.platformCode}::${dep.direction}`;
      let group = map.get(key);
      if (!group) {
        group = {
          platformCode: dep.platformCode,
          direction: dep.direction,
          rows: [],
        };
        map.set(key, group);
      }
      group.rows.push(dep);
    }

    const list = Array.from(map.values()).map((g) => ({
      ...g,
      rows: [...g.rows].sort((a, b) => {
        if (a.departureSec > 0 && b.departureSec > 0) {
          return a.departureSec - b.departureSec;
        }
        return a.minutes - b.minutes;
      }),
    }));

    list.sort((a, b) => a.platformCode.localeCompare(b.platformCode, undefined, { numeric: true }));
    return compact ? list.slice(0, 1) : list;
  }, [compact, rows]);

  const boardClassName = `${styles.board} ${compact ? styles.boardCompact : ""} ${embedded ? styles.boardEmbedded : ""}`;

  if (effectiveLoading) {
    return (
      <div
        className={boardClassName}
        aria-busy="true"
        aria-label={`Loading ${getStationName(stationId)} departures`}
      >
        <div className={styles.placeholderRow} />
        <div className={styles.placeholderRow} />
        <div className={styles.placeholderRow} />
      </div>
    );
  }

  const nowServiceSec = SAMPLE_DATA_ONLY
    ? MOCK_NOW_SEC + elapsedTickSec
    : nowMs > 0
      ? toServiceClock(new Date(nowMs)).timeSec
      : null;

  const staleMin =
    !live.estimated && snapshot.stale && snapshot.ageMs !== null
      ? Math.max(1, Math.round(snapshot.ageMs / 60_000))
      : null;

  const offlineNote =
    departures === undefined && live.estimated
      ? formatOfflineEstimateNote(live.offlineMode ?? "schedule-only", live.offlineAgeMs, "Times")
      : null;

  return (
    <div className={boardClassName}>
      {offlineNote ? (
        <p className="type-small" style={{ color: "var(--text-2)" }}>
          {offlineNote}
        </p>
      ) : staleMin !== null ? (
        <p className="type-small" style={{ color: "var(--text-2)" }}>
          Live data is {staleMin} min old. Times may be off.
        </p>
      ) : null}

      {!compact && elevatorAlerts.length > 0 && (
        <Link href={`/alerts?station=${stationId}&type=elevator`} className={styles.elevatorRow}>
          <Accessibility size={18} strokeWidth={1.5} aria-hidden="true" />
          <span className="type-small">
            {elevatorAlerts[0]!.header}
            {elevatorAlerts.length > 1 ? ` and ${elevatorAlerts.length - 1} more` : ""}
          </span>
        </Link>
      )}

      {platforms.length === 0 ? (
        departures === undefined && live.error ? (
          <p className="type-small" style={{ color: "var(--signal-critical)" }} role="alert">
            {live.error}
          </p>
        ) : (
          <p className="type-small" style={{ color: "var(--text-3)" }}>
            {EMPTY_COPY.noDeparturesAtPlatform}
          </p>
        )
      ) : (
        <LayoutGroup>
          <div className={styles.platformsStack}>
            {platforms.map((group) => {
              const groupKey = `${group.platformCode}::${group.direction}`;
              const isExpanded = Boolean(expandedPlatforms[groupKey]);
              const limit = compact ? 3 : 4;
              const visibleRows = isExpanded ? group.rows : group.rows.slice(0, limit);
              const hasMore = !compact && group.rows.length > limit;

              return (
                <section
                  key={groupKey}
                  aria-label={`Platform ${group.platformCode} ${group.direction}`}
                  className={styles.platformSection}
                >
                  <header className={styles.platformHeader}>
                    <h3 className="type-subheading tnum">Platform {group.platformCode}</h3>
                    <span className="type-small" style={{ color: "var(--text-2)" }}>
                      {group.direction}
                    </span>
                  </header>

                  <div className={styles.rows}>
                    <AnimatePresence initial={false}>
                      {visibleRows.map((dep, idx) => {
                        const hasResolvedSec = dep.departureSec > 0 && nowServiceSec !== null;
                        const secLeft = hasResolvedSec
                          ? dep.departureSec - nowServiceSec
                          : dep.minutes * 60;
                        const minsLeft = hasResolvedSec
                          ? Math.max(0, Math.round(secLeft / 60))
                          : dep.minutes;
                        const isLeaving =
                          dep.isLeaving || (hasResolvedSec ? secLeft <= 30 : dep.minutes === 0);
                        const delayText = formatDelay(dep.delaySec);
                        const lineName = lineById.get(dep.lineId)?.name ?? dep.lineId;
                        const minsText = dep.estimated ? `~${minsLeft}` : String(minsLeft);
                        const ariaLabel =
                          (isLeaving
                            ? `${dep.destinationName} ${lineName} train leaving now, platform ${dep.platformCode}`
                            : `${dep.destinationName} ${lineName} train in ${dep.estimated ? "about " : ""}${minsLeft} minutes, platform ${dep.platformCode}`) +
                          (dep.fromSchedule
                            ? ", scheduled time"
                            : dep.estimated
                              ? ", estimate"
                              : "");

                        const content = (
                          <div className={styles.rowInner}>
                            <LineTag lineId={dep.lineId} variant="edge" />
                            <div className={styles.rowMain}>
                              <span className="type-body-strong">{dep.destinationName}</span>
                              <span className={styles.rowMeta}>
                                {typeof dep.length === "number" && dep.length > 0 && (
                                  <span className="type-small" style={{ color: "var(--text-2)" }}>
                                    {dep.length} cars
                                  </span>
                                )}
                                {dep.fromSchedule && (
                                  <span className="type-small" style={{ color: "var(--text-2)" }}>
                                    Scheduled
                                  </span>
                                )}
                                {delayText && (
                                  <span
                                    className="type-small"
                                    style={{ color: "var(--signal-attention)" }}
                                  >
                                    {dep.estimated ? `~${delayText}` : delayText}
                                  </span>
                                )}
                              </span>
                            </div>

                            <div className={styles.rowCountdown}>
                              {isLeaving ? (
                                <span className="type-body-strong">
                                  {dep.estimated ? "~Leaving" : "Leaving"}
                                </span>
                              ) : (
                                <span
                                  className={styles.countdownPair}
                                  aria-label={`${minsText} min`}
                                >
                                  {dep.estimated && (
                                    <span className="type-numeric-l" aria-hidden="true">
                                      ~
                                    </span>
                                  )}
                                  <RollingDigits value={minsLeft} className="type-numeric-l" />
                                  <span className="type-small" style={{ color: "var(--text-2)" }}>
                                    min
                                  </span>
                                </span>
                              )}
                            </div>
                          </div>
                        );

                        return (
                          <motion.div
                            key={dep.id}
                            layout={!reduced}
                            initial={reduced ? false : { opacity: 0, y: 8 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                            transition={{
                              duration: reduced ? 0.1 : 0.24,
                              delay: reduced ? 0 : Math.min(idx, 8) * 0.04,
                              ease: [0.16, 1, 0.3, 1],
                            }}
                            className={styles.rowWrap}
                          >
                            {dep.tripId ? (
                              onSelectTrain ? (
                                <button
                                  type="button"
                                  className={styles.rowLink}
                                  aria-label={ariaLabel}
                                  onClick={() => onSelectTrain(dep.tripId!)}
                                >
                                  {content}
                                </button>
                              ) : (
                                <Link
                                  href={buildFollowTrainMapHref(dep.tripId)}
                                  className={styles.rowLink}
                                  aria-label={ariaLabel}
                                >
                                  {content}
                                </Link>
                              )
                            ) : (
                              <div className={styles.rowStatic} aria-label={ariaLabel}>
                                {content}
                              </div>
                            )}
                          </motion.div>
                        );
                      })}
                    </AnimatePresence>
                  </div>

                  {hasMore && (
                    <div className={styles.showAllWrap}>
                      <Button
                        variant="quiet"
                        onClick={() =>
                          setExpandedPlatforms((prev) => ({
                            ...prev,
                            [groupKey]: !prev[groupKey],
                          }))
                        }
                      >
                        {isExpanded ? "Show fewer" : "Show all"}
                      </Button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </LayoutGroup>
      )}
    </div>
  );
}
