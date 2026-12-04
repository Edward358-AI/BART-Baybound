"use client";

import type { Disruption } from "@tidebound/bart-math";
import { getLineCssColor, STORAGE_KEYS } from "@tidebound/bart-ui";
import { motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";

import {
  NETWORK_LINES,
  NETWORK_PROJECTION,
  NETWORK_STATIONS,
  projectLatLng,
} from "@/generated/network-data";
import { lineById } from "@/lib/bart-static";
import { useHydratedReducedMotion } from "@/lib/motion";
import { TRAIN_ARROW_PATH, TRAIN_ARROW_RING } from "@/lib/train-arrow";
import type { TrackedTrain } from "@/lib/types";

const NETWORK_STATION_BY_ID = new Map(NETWORK_STATIONS.map((st) => [st.id, st]));

export interface NetworkGraphicProps {
  trains?: readonly TrackedTrain[];
  disruptions?: readonly Disruption[];
  highlightedTripId?: string | null;
  onSelectTrain?: (tripId: string) => void;
  animateIntro?: boolean;
  className?: string;
}

export function NetworkGraphic({
  trains = [],
  disruptions = [],
  highlightedTripId = null,
  onSelectTrain,
  animateIntro = false,
  className = "",
}: NetworkGraphicProps) {
  const reduced = useHydratedReducedMotion();
  const [shouldAnimate, setShouldAnimate] = useState(false);

  useEffect(() => {
    if (!animateIntro || reduced) {
      setShouldAnimate(false);
      return;
    }
    try {
      const alreadyPlayed = window.sessionStorage.getItem(STORAGE_KEYS.heroPlayed) === "1";
      if (!alreadyPlayed) {
        setShouldAnimate(true);
        window.sessionStorage.setItem(STORAGE_KEYS.heroPlayed, "1");
      }
    } catch {
      setShouldAnimate(true);
    }
  }, [animateIntro, reduced]);

  const strokeW = 3;

  const affectedStationRings = useMemo(() => {
    const map = new Map<string, "no-service" | "delayed">();
    for (const d of disruptions) {
      for (const stationId of d.stationIds) {
        const existing = map.get(stationId);
        if (d.kind === "no-service" || !existing) {
          map.set(stationId, d.kind);
        }
      }
    }
    return map;
  }, [disruptions]);

  return (
    <svg
      viewBox={`0 0 ${NETWORK_PROJECTION.width} ${NETWORK_PROJECTION.height}`}
      fill="none"
      role="img"
      aria-label="Simplified BART rail network diagram with live train positions"
      // An attribute, not a style, so a className can size the graphic.
      width="100%"
      className={className}
      style={{
        height: "auto",
        display: "block",
        overflow: "visible",
      }}
    >
      {/* Primary rail line strokes */}
      <g>
        {NETWORK_LINES.map((line, idx) => {
          const strokeColor = getLineCssColor(line.id, line.color);
          return shouldAnimate ? (
            <motion.path
              key={line.id}
              d={line.path}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{
                duration: 1.2,
                delay: idx * 0.12,
                ease: [0.16, 1, 0.3, 1],
              }}
            />
          ) : (
            <path
              key={line.id}
              d={line.path}
              stroke={strokeColor}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}
      </g>

      {/* Disruption stretch overlays beneath station dots and live trains */}
      {disruptions.length > 0 && (
        <g>
          {disruptions.map((d) => {
            const pts = d.stationIds
              .map((id) => NETWORK_STATION_BY_ID.get(id))
              .filter((st): st is NonNullable<typeof st> => Boolean(st));
            if (pts.length < 2) return null;
            const color =
              d.kind === "no-service" ? "var(--signal-critical)" : "var(--signal-attention)";
            const label =
              d.kind === "no-service"
                ? `${lineById.get(d.lineId)?.name ?? d.lineId} line service suspension`
                : `${lineById.get(d.lineId)?.name ?? d.lineId} line delays`;
            return (
              <polyline
                key={d.id}
                points={pts.map((st) => `${st.x},${st.y}`).join(" ")}
                stroke={color}
                strokeWidth={d.kind === "no-service" ? 5.5 : 4.5}
                strokeOpacity={d.kind === "no-service" ? 0.4 : 0.35}
                strokeDasharray={d.kind === "no-service" ? "6 6" : undefined}
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              >
                <title>{label}</title>
              </polyline>
            );
          })}
        </g>
      )}

      {/* Station dots: 8px ring regular, 12px ring transfer */}
      <g>
        {NETWORK_STATIONS.map((st, idx) => {
          const r = st.isTransfer ? 5.5 : 3.5;
          const fadeDelay = 0.25 + (idx % 12) * 0.05;
          const disruptionKind = affectedStationRings.get(st.id);
          const ringColor =
            disruptionKind === "no-service"
              ? "var(--signal-critical)"
              : disruptionKind === "delayed"
                ? "var(--signal-attention)"
                : null;
          return shouldAnimate ? (
            <motion.g
              key={st.id}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.24, delay: fadeDelay, ease: [0.16, 1, 0.3, 1] }}
            >
              {ringColor && (
                <circle
                  cx={st.x}
                  cy={st.y}
                  r={st.isTransfer ? 7.5 : 5.5}
                  fill="none"
                  stroke={ringColor}
                  strokeWidth={1.75}
                />
              )}
              <circle
                cx={st.x}
                cy={st.y}
                r={r}
                fill="var(--bg)"
                stroke="var(--text-1)"
                strokeWidth={2}
              >
                <title>{st.name}</title>
              </circle>
            </motion.g>
          ) : (
            <g key={st.id}>
              {ringColor && (
                <circle
                  cx={st.x}
                  cy={st.y}
                  r={st.isTransfer ? 7.5 : 5.5}
                  fill="none"
                  stroke={ringColor}
                  strokeWidth={1.75}
                />
              )}
              <circle
                cx={st.x}
                cy={st.y}
                r={r}
                fill="var(--bg)"
                stroke="var(--text-1)"
                strokeWidth={2}
              >
                <title>{st.name}</title>
              </circle>
            </g>
          );
        })}
      </g>

      {/* Live trains: arrows in the line color pointing the way they're heading (DESIGN.md §7) */}
      <g>
        {trains.map((train) => {
          const [x, y] = projectLatLng(train.lat, train.lng);
          const rawColor = lineById.get(train.lineId)?.color;
          const color = rawColor ? getLineCssColor(train.lineId, rawColor) : "var(--text-1)";
          const isHighlighted = highlightedTripId === train.tripId;
          const InteractiveWrapper = onSelectTrain ? "g" : "g";

          const dot = (
            <InteractiveWrapper
              key={train.tripId}
              style={{ cursor: onSelectTrain ? "pointer" : "default" }}
              onClick={onSelectTrain ? () => onSelectTrain(train.tripId) : undefined}
              role={onSelectTrain ? "button" : undefined}
              tabIndex={onSelectTrain ? 0 : undefined}
              aria-label={
                onSelectTrain
                  ? `${lineById.get(train.lineId)?.name ?? train.lineId} line train toward ${train.headsign}`
                  : undefined
              }
              onKeyDown={
                onSelectTrain
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectTrain(train.tripId);
                      }
                    }
                  : undefined
              }
            >
              {isHighlighted && (
                <circle cx={x} cy={y} r={13} fill="none" stroke="var(--text-1)" strokeWidth={2} />
              )}
              <g transform={`translate(${x} ${y}) rotate(${train.bearingDeg})`}>
                <path
                  d={TRAIN_ARROW_PATH}
                  fill={color}
                  stroke="var(--bg)"
                  strokeWidth={TRAIN_ARROW_RING * 2}
                  strokeLinejoin="round"
                  paintOrder="stroke"
                />
              </g>
              <title>{`${lineById.get(train.lineId)?.name ?? train.lineId} toward ${train.headsign}`}</title>
            </InteractiveWrapper>
          );

          if (shouldAnimate) {
            return (
              <motion.g
                key={train.tripId}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.24, delay: 1.3, ease: [0.16, 1, 0.3, 1] }}
              >
                {dot}
              </motion.g>
            );
          }

          return dot;
        })}
      </g>
    </svg>
  );
}
