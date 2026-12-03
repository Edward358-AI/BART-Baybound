"use client";

import type { StationId } from "@baybound/bart-data";
import { STOP_ALARM_LIMIT_COPY } from "@baybound/bart-ui";
import Link from "next/link";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/Button";
import { ChangedValue } from "@/components/ui/ChangedValue";
import { LineTag } from "@/components/ui/LineTag";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { SignalGlyph } from "@/components/ui/SignalGlyph";
import { getStationName } from "@/lib/bart-static";
import { formatClockTime } from "@/lib/format";
import { usePreferences } from "@/lib/preferences";
import type { TrackedTrain } from "@/lib/types";

import styles from "./StopAlarmCard.module.css";

const LEAD_OPTIONS = [
  { value: "1", label: "1 min" },
  { value: "2", label: "2 min" },
  { value: "5", label: "5 min" },
] as const;

export interface StopAlarmCardProps {
  train: TrackedTrain;
  initialStationId?: StationId;
  /** Optional simulated delay shift for UI design preview on Home/examples. */
  previewDelayShiftSec?: number;
  previewState?: "ARMED" | "FIRED" | "CANCELED";
}

export function StopAlarmCard({
  train,
  initialStationId,
  previewDelayShiftSec = 0,
  previewState,
}: StopAlarmCardProps) {
  const { stopAlarms, armStopAlarm, cancelStopAlarm, showToast } = usePreferences();

  const existingAlarm = stopAlarms.find((a) => a.tripId === train.tripId);

  const defaultStopId =
    existingAlarm?.stationId ??
    initialStationId ??
    train.upcomingStops[train.upcomingStops.length - 1]?.stationId ??
    train.nextStationId;

  const [selectedStopId, setSelectedStopId] = useState<StationId>(defaultStopId);
  const [leadMinutes, setLeadMinutes] = useState<1 | 2 | 5>(existingAlarm?.leadMinutes ?? 2);
  const [simulatedShiftSec, setSimulatedShiftSec] = useState(previewDelayShiftSec);

  const selectedStop = useMemo(
    () => train.upcomingStops.find((s) => s.stationId === selectedStopId) ?? train.upcomingStops[0],
    [selectedStopId, train.upcomingStops],
  );

  const baseArrivalSec = selectedStop?.arrivalSec ?? 18 * 3600 + 17 * 60;
  const arrivalSec = baseArrivalSec + simulatedShiftSec;
  const alarmSec = arrivalSec - leadMinutes * 60;
  const isArmed = Boolean(existingAlarm);
  const movedByDelay = simulatedShiftSec >= 60;

  const handleArm = () => {
    armStopAlarm({
      tripId: train.tripId,
      lineId: train.lineId,
      headsign: train.headsign,
      stationId: selectedStopId,
      leadMinutes,
      arrivalSec,
      delaySec: train.delaySec + simulatedShiftSec,
      alarmSec,
    });
  };

  return (
    <section className={styles.card} aria-label="Stop alarm">
      <div className={styles.header}>
        <LineTag lineId={train.lineId} variant="full" />
        <span className="type-small" style={{ color: "var(--text-2)" }}>
          Toward {train.headsign}
        </span>
      </div>

      {previewState === "FIRED" && (
        <div className={styles.firedBanner} role="alert" aria-live="assertive">
          <SignalGlyph tone="fine" size={10} />
          <span className="type-small-strong">
            Your stop is next: {getStationName(selectedStopId)}, about {leadMinutes} min
          </span>
        </div>
      )}

      {previewState === "CANCELED" && (
        <div className={styles.canceledBanner} role="alert" aria-live="assertive">
          <SignalGlyph tone="critical" size={10} />
          <div className={styles.canceledBody}>
            <span className="type-small-strong">
              Your train won&apos;t stop at {getStationName(selectedStopId)}
            </span>
            <Link href={`/plan?from=${train.nextStationId}`} className="type-small hairline-link">
              Plan from {getStationName(train.nextStationId)}
            </Link>
          </div>
        </div>
      )}

      <div className={styles.field}>
        <label
          htmlFor={`stop-select-${train.tripId}`}
          className="type-small"
          style={{ color: "var(--text-2)" }}
        >
          Your stop
        </label>
        <select
          id={`stop-select-${train.tripId}`}
          className={styles.select}
          value={selectedStopId}
          onChange={(e) => setSelectedStopId(e.target.value as StationId)}
        >
          {train.upcomingStops.map((stop) => (
            <option key={stop.stationId} value={stop.stationId}>
              {getStationName(stop.stationId)} (
              {formatClockTime(stop.arrivalSec + simulatedShiftSec)})
            </option>
          ))}
        </select>
      </div>

      <div className={styles.field}>
        <span className="type-small" style={{ color: "var(--text-2)" }}>
          Alert me
        </span>
        <SegmentedControl
          ariaLabel="Alert lead time"
          options={LEAD_OPTIONS}
          value={String(leadMinutes) as "1" | "2" | "5"}
          onChange={(val) => setLeadMinutes(Number(val) as 1 | 2 | 5)}
        />
      </div>

      <div className={styles.timeReadout}>
        <p className="type-heading tnum">
          Alarm at{" "}
          <ChangedValue changed={movedByDelay} triggerKey={simulatedShiftSec}>
            {formatClockTime(alarmSec)}
          </ChangedValue>
        </p>
        <p className="type-small tnum" style={{ color: "var(--text-2)" }}>
          Arrives {formatClockTime(arrivalSec)}
        </p>
        {movedByDelay && (
          <p className="type-small" style={{ color: "var(--signal-attention)" }}>
            Train running {Math.round(simulatedShiftSec / 60)} min late. Alarm moved to{" "}
            {formatClockTime(alarmSec)}.
          </p>
        )}
      </div>

      <div className={styles.actions}>
        {isArmed ? (
          <Button variant="secondary" onClick={() => cancelStopAlarm(train.tripId)}>
            Cancel alarm
          </Button>
        ) : (
          <Button variant="primary" onClick={handleArm}>
            Set alarm
          </Button>
        )}

        <Button
          variant="quiet"
          onClick={() => {
            const next = simulatedShiftSec === 0 ? 180 : 0;
            setSimulatedShiftSec(next);
            if (next > 0) showToast("Simulated 3 min delay");
          }}
        >
          {simulatedShiftSec > 0 ? "Reset delay" : "Preview delay shift"}
        </Button>
      </div>

      <p className="type-small" style={{ color: "var(--text-3)" }}>
        {STOP_ALARM_LIMIT_COPY}
      </p>
    </section>
  );
}
