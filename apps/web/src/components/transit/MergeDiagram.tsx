"use client";

import type { SyncItinerary } from "@tidebound/bart-math";
import { getLineCssColor } from "@tidebound/bart-ui";
import { useEffect, useState } from "react";

import { ChangedValue } from "@/components/ui/ChangedValue";
import { getStationName, lineById } from "@/lib/bart-static";
import { formatClockTime, formatSyncInstructionText } from "@/lib/format";
import { pickLocalRiderPlan } from "@/lib/sync-perspective";
import type { SyncChangedFields } from "@/lib/types";

import styles from "./MergeDiagram.module.css";

export interface MergeDiagramProps {
  itinerary: SyncItinerary;
  riderNames?: readonly string[];
  localRiderId?: string | null;
  changedFields?: SyncChangedFields;
  changeTriggerKey?: string | number;
  showInstructions?: boolean;
}

export function MergeDiagram({
  itinerary,
  riderNames = ["You", "Your friend"],
  localRiderId,
  changedFields,
  changeTriggerKey,
  showInstructions = true,
}: MergeDiagramProps) {
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  const riderA = itinerary.riders[0];
  const riderB = itinerary.riders[1];
  if (!riderA || !riderB) return null;
  const localRider = pickLocalRiderPlan(itinerary, localRiderId) ?? riderA;
  const isLocalA = localRider.riderId === riderA.riderId;
  const isLocalB = localRider.riderId === riderB.riderId;

  const nameA = riderNames[0] ?? "You";
  const nameB = riderNames[1] ?? "Your friend";

  const lineA = lineById.get(riderA.approachLegs[0]?.lineId ?? riderA.sharedLeg?.lineId ?? "");
  const lineB = lineById.get(riderB.approachLegs[0]?.lineId ?? riderB.sharedLeg?.lineId ?? "");
  const lineShared = lineById.get(itinerary.sharedLineId ?? "");

  const colorA = lineA ? getLineCssColor(lineA.id, lineA.color) : "var(--text-1)";
  const colorB = lineB ? getLineCssColor(lineB.id, lineB.color) : "var(--text-1)";
  const sharedColor = lineShared ? getLineCssColor(lineShared.id, lineShared.color) : colorA;

  // Responsive track separation: 16px on mobile, 52px on desktop (DESIGN.md §10.8).
  const trackGap = isMobile ? 16 : 52;
  const xA = 20;
  const xB = xA + trackGap;
  const xMerge = (xA + xB) / 2;
  const labelsX = xB + 28;
  const bendSize = Math.round((xB - xA) / 2);

  const yHeader = 16;
  const yStartA = 46;
  const yStartB = 108;
  const yMeetPre = 152;
  const yMeet = yMeetPre + bendSize;
  const hasSharedLeg =
    itinerary.kind !== "nexus-meet" &&
    itinerary.destination !== null &&
    itinerary.sharedLineId !== null;
  const yDest = hasSharedLeg ? yMeet + 86 : yMeet + 24;
  const svgHeight = yDest + 24;
  const svgWidth = isMobile ? 350 : 520;

  const platformA = riderA.legs[0]?.originPlatformCode;
  const platformB = riderB.legs[0]?.originPlatformCode;
  const hasBusA = riderA.legs.some((l) => lineById.get(l.lineId)?.kind === "bus");
  const hasBusB = riderB.legs.some((l) => lineById.get(l.lineId)?.kind === "bus");
  const meetName = getStationName(itinerary.meetStationId);
  const destName = itinerary.destination ? getStationName(itinerary.destination) : null;
  const waitMinA = Math.round(riderA.meetWaitSec / 60);
  const waitMinB = Math.round(riderB.meetWaitSec / 60);

  return (
    <div className={styles.wrap}>
      <svg
        viewBox={`0 0 ${svgWidth} ${svgHeight}`}
        className={styles.svg}
        role="img"
        aria-label={`Train Sync route diagram merging ${nameA} and ${nameB} at ${meetName}`}
      >
        {/* Each name sits just above its rider's first node, left-aligned to the track, so the
            names never share a row and can't collide however close the tracks are. */}
        <text x={xA - 4} y={yHeader} className={styles.riderLabel}>
          {nameA}
        </text>
        <text x={xB - 4} y={yStartB - 16} className={styles.riderLabel}>
          {nameB}
        </text>

        {itinerary.kind === "same-train" ? (
          <>
            {/* Primary line strokes */}
            <path
              d={`M ${xA} ${yStartA} L ${xA} ${yMeetPre} L ${xMerge} ${yMeet}`}
              stroke={colorA}
              strokeWidth={3}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
            <path
              d={`M ${xB} ${yStartB} L ${xB} ${yMeetPre} L ${xMerge} ${yMeet}`}
              stroke={colorB}
              strokeWidth={3}
              strokeDasharray="2 5"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
            <line
              x1={xMerge}
              y1={yMeet}
              x2={xMerge}
              y2={yDest}
              stroke={sharedColor}
              strokeWidth={3}
              strokeLinecap="round"
            />
          </>
        ) : (
          <>
            {/* Track A */}
            <path
              d={`M ${xA} ${yStartA} L ${xA} ${yMeetPre} L ${xMerge} ${yMeet}`}
              stroke={colorA}
              strokeWidth={3}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />

            {/* Track B */}
            <path
              d={`M ${xB} ${yStartB} L ${xB} ${yMeetPre} L ${xMerge} ${yMeet}`}
              stroke={colorB}
              strokeWidth={3}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />

            {/* Shared leg (nexus-board) */}
            {hasSharedLeg && (
              <line
                x1={xMerge}
                y1={yMeet}
                x2={xMerge}
                y2={yDest}
                stroke={sharedColor}
                strokeWidth={3}
                strokeLinecap="round"
              />
            )}
          </>
        )}

        {/* Origin nodes */}
        <circle cx={xA} cy={yStartA} r={4.5} fill="var(--text-1)" />
        <circle cx={xB} cy={yStartB} r={4.5} fill="var(--text-1)" />

        {/* Meeting station 12px ring */}
        <circle
          cx={xMerge}
          cy={yMeet}
          r={6}
          fill="var(--bg)"
          stroke="var(--text-1)"
          strokeWidth={2}
        />

        {/* Shared destination filled node */}
        {hasSharedLeg && <circle cx={xMerge} cy={yDest} r={4.5} fill="var(--text-1)" />}

        {/* HTML labels positioned cleanly beside nodes for ChangedValue support */}
        <foreignObject x={labelsX} y={yStartA - 12} width={svgWidth - labelsX} height={28}>
          <div className={styles.nodeLabelRow}>
            <ChangedValue
              changed={isLocalA && changedFields?.departureTime}
              triggerKey={changeTriggerKey}
              className="type-body-strong tnum"
            >
              {formatClockTime(riderA.departureSec)}
            </ChangedValue>
            <span className="type-body-strong">{getStationName(riderA.origin)}</span>
            {hasBusA ? (
              <span className="type-small" style={{ color: "var(--signal-attention)" }}>
                Bus bridge
              </span>
            ) : (
              platformA && (
                <span className="type-small tnum" style={{ color: "var(--text-2)" }}>
                  Platform {platformA}
                </span>
              )
            )}
          </div>
        </foreignObject>

        <foreignObject x={labelsX} y={yStartB - 12} width={svgWidth - labelsX} height={28}>
          <div className={styles.nodeLabelRow}>
            <ChangedValue
              changed={isLocalB && changedFields?.departureTime}
              triggerKey={changeTriggerKey}
              className="type-body-strong tnum"
            >
              {formatClockTime(riderB.departureSec)}
            </ChangedValue>
            <span className="type-body-strong">{getStationName(riderB.origin)}</span>
            {hasBusB ? (
              <span className="type-small" style={{ color: "var(--signal-attention)" }}>
                Bus bridge
              </span>
            ) : (
              platformB && (
                <span className="type-small tnum" style={{ color: "var(--text-2)" }}>
                  Platform {platformB}
                </span>
              )
            )}
          </div>
        </foreignObject>

        <foreignObject x={labelsX} y={yMeet - 14} width={svgWidth - labelsX} height={44}>
          <div className={styles.meetLabelBlock}>
            <div className={styles.nodeLabelRow}>
              <ChangedValue
                changed={changedFields?.meetTime}
                triggerKey={changeTriggerKey}
                className="type-body-strong tnum"
              >
                {formatClockTime(itinerary.meetTimeSec)}
              </ChangedValue>
              <span className="type-body-strong">
                {meetName}
                {itinerary.kind !== "nexus-meet" ? " (together)" : ""}
              </span>
            </div>
            {itinerary.kind === "nexus-meet" && (
              <span className="type-small" style={{ color: "var(--text-2)" }}>
                {waitMinA > 0
                  ? `${nameA} waits ${waitMinA} min`
                  : waitMinB > 0
                    ? `${nameB} waits ${waitMinB} min`
                    : "Both arrive together"}
              </span>
            )}
          </div>
        </foreignObject>

        {hasSharedLeg && destName && (
          <foreignObject x={labelsX} y={yDest - 12} width={svgWidth - labelsX} height={28}>
            <div className={styles.nodeLabelRow}>
              <ChangedValue
                changed={changedFields?.arrivalTime}
                triggerKey={changeTriggerKey}
                className="type-body-strong tnum"
              >
                {formatClockTime(localRider.finalArrivalSec)}
              </ChangedValue>
              <span className="type-body-strong">{destName}</span>
            </div>
          </foreignObject>
        )}
      </svg>

      {showInstructions && localRider.instructions.length > 0 && (
        <ol className={styles.instructions}>
          {localRider.instructions.map((step, idx) => (
            <li key={idx} className="type-body">
              {formatSyncInstructionText(step, getStationName)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
