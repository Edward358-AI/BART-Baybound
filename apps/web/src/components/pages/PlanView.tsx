"use client";

import type { StationId } from "@baybound/bart-data";
import type { FareCategoryKey, TripLeg } from "@baybound/bart-math";
import { ERROR_COPY } from "@baybound/bart-ui";
import { ArrowUpDown, ChevronDown, ChevronUp, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { ItineraryCard } from "@/components/transit/ItineraryCard";
import { StopAlarmCard } from "@/components/transit/StopAlarmCard";
import { Button, IconButton } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { StationPicker } from "@/components/ui/StationPicker";
import { fareTable, getStationName, stationById } from "@/lib/bart-static";
import { MOCK_NOW_SEC, getMockItineraries } from "@/lib/mock-data";
import { usePreferences } from "@/lib/preferences";
import type { TrackedTrain } from "@/lib/types";

import styles from "./PlanView.module.css";

type SearchMode = "now" | "depart" | "arrive";

const MODE_OPTIONS = [
  { value: "now", label: "Leave now" },
  { value: "depart", label: "Depart at" },
  { value: "arrive", label: "Arrive by" },
] as const;

export function PlanView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { fareCategory, setFareCategory } = usePreferences();

  const paramFrom = searchParams.get("from")?.toUpperCase() ?? null;
  const paramTo = searchParams.get("to")?.toUpperCase() ?? null;
  const paramMode = (searchParams.get("mode") as SearchMode | null) ?? "now";

  const [fromStation, setFromStation] = useState<StationId | null>(
    paramFrom && stationById.has(paramFrom) ? paramFrom : "FRMT",
  );
  const [toStation, setToStation] = useState<StationId | null>(
    paramTo && stationById.has(paramTo) ? paramTo : "WOAK",
  );
  const [mode, setMode] = useState<SearchMode>(
    paramMode === "depart" || paramMode === "arrive" ? paramMode : "now",
  );
  const [dateInput, setDateInput] = useState("2026-12-02");
  const [timeInput, setTimeInput] = useState("17:42");
  const [laterOffsetSec, setLaterOffsetSec] = useState(0);
  const [mobileFormOpen, setMobileFormOpen] = useState(false);
  const [alarmLeg, setAlarmLeg] = useState<TripLeg | null>(null);

  // Sync URL query params whenever form changes cleanly.
  useEffect(() => {
    const next = new URLSearchParams();
    if (fromStation) next.set("from", fromStation);
    if (toStation) next.set("to", toStation);
    if (mode !== "now") {
      next.set("mode", mode);
      next.set("t", `${dateInput}T${timeInput}`);
    }
    const qs = next.toString();
    router.replace(qs ? `/plan?${qs}` : "/plan", { scroll: false });
  }, [dateInput, fromStation, mode, router, timeInput, toStation]);

  const sameStation = Boolean(fromStation && toStation && fromStation === toStation);

  const itineraries = useMemo(() => {
    if (!fromStation || !toStation || sameStation) return [];
    return getMockItineraries(fromStation, toStation, fareCategory, laterOffsetSec);
  }, [fareCategory, fromStation, laterOffsetSec, sameStation, toStation]);

  const handleSwap = () => {
    setFromStation(toStation);
    setToStation(fromStation);
    setLaterOffsetSec(0);
  };

  const summaryModeText =
    mode === "now"
      ? "leave now"
      : mode === "depart"
        ? `depart ${timeInput}`
        : `arrive by ${timeInput}`;

  const alarmTrain: TrackedTrain | null = alarmLeg
    ? {
        tripId: alarmLeg.tripId,
        routeId: alarmLeg.routeId,
        lineId: alarmLeg.lineId,
        headsign: alarmLeg.headsign,
        directionId: alarmLeg.directionId,
        lat: 37.76,
        lng: -122.25,
        bearingDeg: 0,
        status: "IN_TRANSIT",
        previousStationId: alarmLeg.originStationId,
        nextStationId: alarmLeg.destinationStationId,
        nextPlatformStopId: alarmLeg.destinationPlatformStopId,
        nextPlatformCode: alarmLeg.destinationPlatformCode,
        progress: 0.4,
        delaySec: alarmLeg.arrivalDelaySec,
        etaNextSec: Math.max(60, alarmLeg.arrivalSec - MOCK_NOW_SEC),
        realtime: alarmLeg.realtime,
        approximate: true,
        cars: 8,
        upcomingStops: [
          {
            stationId: alarmLeg.destinationStationId,
            platformCode: alarmLeg.destinationPlatformCode,
            arrivalSec: alarmLeg.arrivalSec,
            scheduledArrivalSec: alarmLeg.scheduledArrivalSec,
            delaySec: alarmLeg.arrivalDelaySec,
          },
        ],
      }
    : null;

  const renderFormControls = () => (
    <div className={styles.formFields}>
      <div className={styles.stationsStack}>
        <StationPicker
          label="From"
          value={fromStation}
          onSelect={(id) => {
            setFromStation(id);
            setLaterOffsetSec(0);
          }}
        />

        <div className={styles.swapRow}>
          <IconButton aria-label="Swap origin and destination" onClick={handleSwap}>
            <ArrowUpDown size={18} strokeWidth={1.5} />
          </IconButton>
        </div>

        <StationPicker
          label="To"
          value={toStation}
          onSelect={(id) => {
            setToStation(id);
            setLaterOffsetSec(0);
          }}
        />
      </div>

      <div className={styles.fieldGroup}>
        <span className="type-small" style={{ color: "var(--text-2)" }}>
          When
        </span>
        <SegmentedControl
          ariaLabel="Trip timing mode"
          options={MODE_OPTIONS}
          value={mode}
          onChange={(val) => {
            setMode(val as SearchMode);
            setLaterOffsetSec(0);
          }}
        />
      </div>

      {mode !== "now" && (
        <div className={styles.dateTimeRow}>
          <div className={styles.fieldGroup}>
            <label htmlFor="plan-date" className="type-small" style={{ color: "var(--text-2)" }}>
              Date
            </label>
            <input
              id="plan-date"
              type="date"
              value={dateInput}
              onChange={(e) => setDateInput(e.target.value)}
              className={styles.nativeInput}
            />
          </div>
          <div className={styles.fieldGroup}>
            <label htmlFor="plan-time" className="type-small" style={{ color: "var(--text-2)" }}>
              Time
            </label>
            <input
              id="plan-time"
              type="time"
              value={timeInput}
              onChange={(e) => setTimeInput(e.target.value)}
              className={styles.nativeInput}
            />
          </div>
        </div>
      )}

      <div className={styles.fieldGroup}>
        <label htmlFor="plan-fare-cat" className="type-small" style={{ color: "var(--text-2)" }}>
          Fare type
        </label>
        <select
          id="plan-fare-cat"
          value={fareCategory}
          onChange={(e) => setFareCategory(e.target.value as FareCategoryKey)}
          className={styles.nativeInput}
        >
          {fareTable.categories.map((cat) => (
            <option key={cat.key} value={cat.key}>
              {cat.description}
            </option>
          ))}
        </select>
      </div>

      {sameStation && (
        <p className="type-small" style={{ color: "var(--signal-critical)" }} role="alert">
          {ERROR_COPY.sameStations}
        </p>
      )}
    </div>
  );

  return (
    <div className={`container ${styles.page}`}>
      <h1 className="type-title">Plan a trip</h1>

      {/* Mobile collapsible summary bar */}
      {fromStation && toStation && (
        <div className={styles.mobileSummaryWrap}>
          <button
            type="button"
            className={styles.mobileSummaryBtn}
            aria-expanded={mobileFormOpen}
            onClick={() => setMobileFormOpen((v) => !v)}
          >
            <span className="type-body-strong">
              {getStationName(fromStation)} to {getStationName(toStation)}, {summaryModeText}
            </span>
            {mobileFormOpen ? (
              <ChevronUp size={18} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <ChevronDown size={18} strokeWidth={1.5} aria-hidden="true" />
            )}
          </button>

          {mobileFormOpen && <div className={styles.mobileFormDrawer}>{renderFormControls()}</div>}
        </div>
      )}

      <div className={styles.layoutGrid}>
        {/* Desktop left 4 columns sticky form */}
        <aside className={styles.desktopFormCol} aria-label="Trip search">
          <div className={styles.stickyCard}>{renderFormControls()}</div>
        </aside>

        {/* Results right 8 columns */}
        <section className={styles.resultsCol} aria-label="Trip results">
          {!fromStation || !toStation ? (
            <p className="type-body" style={{ color: "var(--text-2)" }}>
              Pick your origin and destination stations to see trips and fares.
            </p>
          ) : sameStation ? (
            <p className="type-body" style={{ color: "var(--text-2)" }}>
              {ERROR_COPY.sameStations}
            </p>
          ) : itineraries.length === 0 ? (
            <p className="type-body" style={{ color: "var(--text-2)" }}>
              {ERROR_COPY.noTripsFound}
            </p>
          ) : (
            <div className={styles.itinerariesStack}>
              {itineraries.map((itinerary, idx) => (
                <ItineraryCard
                  key={itinerary.id}
                  itinerary={itinerary}
                  defaultExpanded={idx === 0}
                  onSetStopAlarm={(leg) => setAlarmLeg(leg)}
                />
              ))}

              <div className={styles.laterWrap}>
                <Button variant="quiet" onClick={() => setLaterOffsetSec((prev) => prev + 15 * 60)}>
                  Later trains
                </Button>
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Stop Alarm dialog triggered from itinerary leg */}
      {alarmTrain && (
        <div
          className={styles.alarmScrim}
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) setAlarmLeg(null);
          }}
        >
          <div
            className={styles.alarmDialog}
            role="dialog"
            aria-modal="true"
            aria-label="Set stop alarm"
          >
            <div className={styles.alarmDialogHeader}>
              <h2 className="type-subheading">Stop alarm</h2>
              <IconButton aria-label="Close stop alarm" onClick={() => setAlarmLeg(null)}>
                <X size={20} strokeWidth={1.5} />
              </IconButton>
            </div>
            <StopAlarmCard train={alarmTrain} initialStationId={alarmLeg?.destinationStationId} />
          </div>
        </div>
      )}
    </div>
  );
}
