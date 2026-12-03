"use client";

import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { motion } from "motion/react";
import { useEffect, useState } from "react";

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

export interface NetworkGraphicProps {
  trains?: readonly TrackedTrain[];
  highlightedTripId?: string | null;
  onSelectTrain?: (tripId: string) => void;
  animateIntro?: boolean;
  className?: string;
}

export function NetworkGraphic({
  trains = [],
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
      {/* Light-theme 1px line casing rendered beneath color strokes */}
      <g aria-hidden="true">
        {NETWORK_LINES.map((line, idx) =>
          shouldAnimate ? (
            <motion.path
              key={`casing-${line.id}`}
              d={line.path}
              stroke="var(--line-casing)"
              strokeWidth={strokeW + 2}
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{
                duration: 1.2,
                delay: 0.2 + idx * 0.12,
                ease: [0.16, 1, 0.3, 1],
              }}
            />
          ) : (
            <path
              key={`casing-${line.id}`}
              d={line.path}
              stroke="var(--line-casing)"
              strokeWidth={strokeW + 2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ),
        )}
      </g>

      {/* Primary rail line strokes */}
      <g>
        {NETWORK_LINES.map((line, idx) =>
          shouldAnimate ? (
            <motion.path
              key={line.id}
              d={line.path}
              stroke={line.color}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{
                duration: 1.2,
                delay: 0.2 + idx * 0.12,
                ease: [0.16, 1, 0.3, 1],
              }}
            />
          ) : (
            <path
              key={line.id}
              d={line.path}
              stroke={line.color}
              strokeWidth={strokeW}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ),
        )}
      </g>

      {/* Station dots: 8px ring regular, 12px ring transfer */}
      <g>
        {NETWORK_STATIONS.map((st, idx) => {
          const r = st.isTransfer ? 5.5 : 3.5;
          const fadeDelay = 0.45 + (idx % 12) * 0.06;
          return shouldAnimate ? (
            <motion.circle
              key={st.id}
              cx={st.x}
              cy={st.y}
              r={r}
              fill="var(--bg)"
              stroke="var(--text-1)"
              strokeWidth={2}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.24, delay: fadeDelay, ease: [0.16, 1, 0.3, 1] }}
            >
              <title>{st.name}</title>
            </motion.circle>
          ) : (
            <circle
              key={st.id}
              cx={st.x}
              cy={st.y}
              r={r}
              fill="var(--bg)"
              stroke="var(--text-1)"
              strokeWidth={2}
            >
              <title>{st.name}</title>
            </circle>
          );
        })}
      </g>

      {/* Live trains: arrows in the line color pointing the way they're heading (DESIGN.md §7) */}
      <g>
        {trains.map((train) => {
          const [x, y] = projectLatLng(train.lat, train.lng);
          const color = lineById.get(train.lineId)?.color ?? "var(--text-1)";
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
                  fill="none"
                  stroke="var(--line-casing)"
                  strokeWidth={TRAIN_ARROW_RING * 2 + 2}
                  strokeLinejoin="round"
                />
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
                transition={{ duration: 0.24, delay: 1.5, ease: [0.16, 1, 0.3, 1] }}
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
