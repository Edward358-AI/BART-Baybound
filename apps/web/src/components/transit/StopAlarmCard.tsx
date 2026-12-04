"use client";

import type { StationId } from "@tidebound/bart-data";
import { STOP_ALARM_LIMIT_COPY } from "@tidebound/bart-ui";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/Button";
import { ChangedValue } from "@/components/ui/ChangedValue";
import { LineTag } from "@/components/ui/LineTag";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { SignalGlyph } from "@/components/ui/SignalGlyph";
import { getStationName } from "@/lib/bart-static";
import { formatClockTime } from "@/lib/format";
import { useLiveData } from "@/lib/live-data";
import { SAMPLE_DATA_ONLY } from "@/lib/mock-data";
import { usePreferences } from "@/lib/preferences";
import {
  detectPushEnvironment,
  registerAlarmPush,
  unregisterAlarmPush,
  type PushEnvironment,
} from "@/lib/push";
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
  previewDelayShiftSec,
  previewState,
}: StopAlarmCardProps) {
  const {
    stopAlarms,
    armStopAlarm,
    updateStopAlarm,
    cancelStopAlarm,
    showToast,
    defaultAlarmLeadMin,
    notificationPrefs,
  } = usePreferences();
  const { offline } = useLiveData();
  const timePrefix = offline ? "~" : "";
  const [pushEnv, setPushEnv] = useState<PushEnvironment>("unsupported");

  useEffect(() => {
    setPushEnv(detectPushEnvironment());
  }, []);

  const selectableStops = useMemo(
    () => train.upcomingStops.filter((s) => !s.skipped),
    [train.upcomingStops],
  );

  const existingAlarm = stopAlarms.find((a) => a.tripId === train.tripId);

  const defaultStopId =
    existingAlarm?.stationId ??
    initialStationId ??
    selectableStops[selectableStops.length - 1]?.stationId ??
    train.nextStationId;

  const [selectedStopId, setSelectedStopId] = useState<StationId>(defaultStopId);
  const [leadMinutes, setLeadMinutes] = useState<1 | 2 | 5>(
    existingAlarm?.leadMinutes ?? defaultAlarmLeadMin,
  );
  const leadTouchedRef = useRef(false);
  const [simulatedShiftSec, setSimulatedShiftSec] = useState(previewDelayShiftSec ?? 0);

  useEffect(() => {
    if (!existingAlarm && !leadTouchedRef.current) {
      setLeadMinutes(defaultAlarmLeadMin);
    }
  }, [defaultAlarmLeadMin, existingAlarm]);

  const selectedStop = useMemo(
    () => selectableStops.find((s) => s.stationId === selectedStopId) ?? selectableStops[0],
    [selectableStops, selectedStopId],
  );
  const resolvedStopId = selectedStop?.stationId ?? selectedStopId;

  const baseArrivalSec = selectedStop?.arrivalSec ?? 18 * 3600 + 17 * 60;
  const arrivalSec = baseArrivalSec + simulatedShiftSec;
  const alarmSec = arrivalSec - leadMinutes * 60;
  const isArmed = Boolean(existingAlarm);
  const movedByDelay = simulatedShiftSec >= 60;
  const showPreviewDelayButton = SAMPLE_DATA_ONLY || previewDelayShiftSec !== undefined;

  const handleArm = () => {
    armStopAlarm({
      tripId: train.tripId,
      lineId: train.lineId,
      headsign: train.headsign,
      stationId: resolvedStopId,
      leadMinutes,
      arrivalSec,
      delaySec: train.delaySec + simulatedShiftSec,
      alarmSec,
    });
    if (
      !SAMPLE_DATA_ONLY &&
      selectableStops.length > 0 &&
      notificationPrefs.enabled &&
      notificationPrefs.stopAlarms
    ) {
      void registerAlarmPush(
        {
          tripId: train.tripId,
          stationId: resolvedStopId,
          leadMinutes,
          lineId: train.lineId,
          headsign: train.headsign,
          arrivalSec,
        },
        { requestPermission: false },
      ).then((reg) => {
        setPushEnv(detectPushEnvironment());
        if (reg) {
          updateStopAlarm(train.tripId, (cur) => ({ ...cur, pushRegistrationId: reg.id }));
        }
      });
    }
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
          value={resolvedStopId}
          disabled={selectableStops.length === 0}
          onChange={(e) => setSelectedStopId(e.target.value as StationId)}
        >
          {selectableStops.length === 0 ? (
            <option value={resolvedStopId}>No upcoming stops</option>
          ) : (
            selectableStops.map((stop) => (
              <option key={stop.stationId} value={stop.stationId}>
                {getStationName(stop.stationId)} (
                {formatClockTime(stop.arrivalSec + simulatedShiftSec)})
              </option>
            ))
          )}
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
          onChange={(val) => {
            leadTouchedRef.current = true;
            setLeadMinutes(Number(val) as 1 | 2 | 5);
          }}
        />
      </div>

      <div className={styles.timeReadout}>
        <p className="type-heading tnum">
          Alarm at{" "}
          <ChangedValue changed={movedByDelay} triggerKey={simulatedShiftSec}>
            {timePrefix}
            {formatClockTime(alarmSec)}
          </ChangedValue>
        </p>
        <p className="type-small tnum" style={{ color: "var(--text-2)" }}>
          Arrives {timePrefix}
          {formatClockTime(arrivalSec)}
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
          <Button
            variant="secondary"
            onClick={() => {
              const regId = existingAlarm?.pushRegistrationId;
              cancelStopAlarm(train.tripId);
              if (!SAMPLE_DATA_ONLY) {
                void unregisterAlarmPush({ id: regId, tripId: train.tripId });
              }
            }}
          >
            Cancel alarm
          </Button>
        ) : (
          <Button variant="primary" onClick={handleArm} disabled={selectableStops.length === 0}>
            Set alarm
          </Button>
        )}

        {showPreviewDelayButton && (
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
        )}
      </div>

      <p className="type-small" style={{ color: "var(--text-3)" }}>
        {existingAlarm?.pushRegistrationId ? (
          "Background alert active. Works even with screen locked."
        ) : !notificationPrefs.enabled || !notificationPrefs.stopAlarms ? (
          <>
            Alerts disabled ·{" "}
            <Link href="/settings#notifications" className="hairline-link">
              Settings
            </Link>
            {pushEnv === "ios-install-required" ? " (add to Home Screen on iOS)" : ""}
          </>
        ) : (
          STOP_ALARM_LIMIT_COPY
        )}
      </p>
    </section>
  );
}
