"use client";

import type { StationId } from "@tidebound/bart-data";
import { toServiceClock } from "@tidebound/bart-math";
import { EMPTY_COPY } from "@tidebound/bart-ui";
import { ChevronDown, Clock, GripVertical, X } from "lucide-react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { DepartureBoard } from "@/components/transit/DepartureBoard";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button, IconButton } from "@/components/ui/Button";
import { LineTag } from "@/components/ui/LineTag";
import { StationPicker } from "@/components/ui/StationPicker";
import { getStationName, lineById, stationById } from "@/lib/bart-static";
import { useLiveDepartures } from "@/lib/live-data";
import { MOCK_NOW_SEC, SAMPLE_DATA_ONLY } from "@/lib/mock-data";
import { useHydratedReducedMotion } from "@/lib/motion";
import { useClockNowMs, useElapsedTickSec, usePreferences } from "@/lib/preferences";

import styles from "./DeparturesView.module.css";

function SavedStationSummary({ stationId }: { stationId: StationId }) {
  const { departures } = useLiveDepartures(stationId, { intervalMs: 30_000 });
  const nowMs = useClockNowMs();
  const elapsedTickSec = useElapsedTickSec();
  const nextDep = [...departures].sort((a, b) => {
    if (a.departureSec > 0 && b.departureSec > 0) {
      return a.departureSec - b.departureSec;
    }
    return a.minutes - b.minutes;
  })[0];

  if (!nextDep) {
    return <>No upcoming trains</>;
  }

  const nowSec = SAMPLE_DATA_ONLY
    ? MOCK_NOW_SEC + elapsedTickSec
    : nowMs > 0
      ? toServiceClock(new Date(nowMs)).timeSec
      : null;
  const hasSec = nextDep.departureSec > 0 && nowSec !== null;
  const minsLeft = hasSec
    ? Math.max(0, Math.round((nextDep.departureSec - nowSec) / 60))
    : nextDep.minutes;
  const leaving =
    nextDep.isLeaving || (hasSec ? nextDep.departureSec - nowSec <= 30 : nextDep.minutes === 0);

  return (
    <>
      {nextDep.destinationName} {leaving ? "Leaving" : `${minsLeft} min`}
    </>
  );
}

export function DeparturesView() {
  const { hydrated, savedStations, addSavedStation, removeSavedStation, reorderSavedStations } =
    usePreferences();
  const reduced = useHydratedReducedMotion();

  const [selectedStation, setSelectedStation] = useState<StationId | null>(null);
  const [editMode, setEditMode] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  useEffect(() => {
    if (!hydrated) return;
    if (savedStations.length === 0) {
      setSelectedStation(null);
      return;
    }
    if (!selectedStation || !savedStations.includes(selectedStation)) {
      setSelectedStation(savedStations[0]!);
    }
  }, [hydrated, savedStations, selectedStation]);

  const moveStation = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= savedStations.length || fromIdx === toIdx) return;
    const movedId = savedStations[fromIdx];
    reorderSavedStations(fromIdx, toIdx);
    if (movedId) {
      setAnnouncement(
        `${getStationName(movedId)} moved to position ${toIdx + 1} of ${savedStations.length}`,
      );
    }
  };

  const renderEditableList = () => (
    <LayoutGroup>
      <div className={styles.savedList}>
        <AnimatePresence initial={false}>
          {savedStations.map((stationId, idx) => {
            const isSelected = selectedStation === stationId;

            return (
              <motion.div
                key={stationId}
                layout={!reduced}
                initial={reduced ? false : { opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                transition={{ duration: reduced ? 0.1 : 0.24, ease: [0.16, 1, 0.3, 1] }}
                className={`${styles.savedRowWrap} ${isSelected && !editMode ? styles.savedRowSelected : ""}`}
                draggable={editMode}
                onDragStart={() => setDragIndex(idx)}
                onDragOver={(e) => {
                  if (!editMode) return;
                  e.preventDefault();
                }}
                onDrop={() => {
                  if (dragIndex !== null && dragIndex !== idx) {
                    moveStation(dragIndex, idx);
                  }
                  setDragIndex(null);
                }}
              >
                {editMode ? (
                  <div className={styles.editRow}>
                    <button
                      type="button"
                      className={styles.dragHandle}
                      aria-label={`Reorder ${getStationName(stationId)}, position ${idx + 1} of ${savedStations.length}. Use up or down arrow keys.`}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          moveStation(idx, idx - 1);
                        } else if (e.key === "ArrowDown") {
                          e.preventDefault();
                          moveStation(idx, idx + 1);
                        }
                      }}
                    >
                      <GripVertical size={18} strokeWidth={1.5} aria-hidden="true" />
                    </button>

                    <div className={styles.savedRowInfo}>
                      <span className="type-body-strong">{getStationName(stationId)}</span>
                    </div>

                    <IconButton
                      aria-label={`Remove ${getStationName(stationId)}`}
                      onClick={() => removeSavedStation(stationId, true)}
                    >
                      <X size={18} strokeWidth={1.5} />
                    </IconButton>
                  </div>
                ) : (
                  <button
                    type="button"
                    className={styles.selectRowBtn}
                    onClick={() => {
                      setSelectedStation(stationId);
                      setMobileSheetOpen(false);
                    }}
                  >
                    <span className="type-body-strong">{getStationName(stationId)}</span>
                    <span className="type-small tnum" style={{ color: "var(--text-2)" }}>
                      <SavedStationSummary stationId={stationId} />
                    </span>
                  </button>
                )}
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </LayoutGroup>
  );

  // Avoid flashing the empty state before client preferences hydrate from localStorage.
  if (!hydrated) {
    return <div className={`container ${styles.page}`} />;
  }

  // No saved stations empty state (§11.4)
  if (savedStations.length === 0) {
    return (
      <div className={`container ${styles.page}`}>
        <header className={styles.pageHeader}>
          <h1 className="type-title">Departures</h1>
        </header>
        <div className={styles.emptyBox}>
          <StationPicker
            label="Save a station"
            placeholder="Search stations"
            onSelect={(id) => addSavedStation(id)}
          />
          <p className="type-small" style={{ color: "var(--text-2)" }}>
            {EMPTY_COPY.savedLocalNote}
          </p>
          <div>
            <Link href="/stations" className="type-small-strong hairline-link">
              Browse all stations
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const openStationSheet = () => {
    setEditMode(false);
    setMobileSheetOpen(true);
  };

  const selectedRailLines = selectedStation
    ? (stationById
        .get(selectedStation)
        ?.lines.filter((lid) => lineById.get(lid)?.kind === "rail") ?? [])
    : [];

  return (
    <div className={`container ${styles.page}`}>
      <div className={styles.srLive} aria-live="polite">
        {announcement}
      </div>

      <header className={styles.pageHeader}>
        <h1 className="type-title">Departures</h1>
        {selectedStation && (
          <Link href={`/stations/${selectedStation}`} className="type-small hairline-link">
            Station details and timetable
          </Link>
        )}
      </header>

      {/* Mobile station header card matching Trip Planner route header parity (below 1024px) */}
      <div className={styles.mobileStationCard}>
        <button
          type="button"
          className={styles.mobileStationTop}
          aria-expanded={mobileSheetOpen}
          onClick={openStationSheet}
        >
          <span className={styles.mobileStationTitleWrap}>
            <span className={styles.mobileStationName}>
              {selectedStation ? getStationName(selectedStation) : "Pick a station"}
            </span>
            {selectedRailLines.length > 0 && (
              <span className={styles.mobileStationLines}>
                {selectedRailLines.map((lid) => (
                  <LineTag key={lid} lineId={lid} variant="full" />
                ))}
              </span>
            )}
          </span>
          <ChevronDown size={18} strokeWidth={1.5} aria-hidden="true" />
        </button>

        <div className={styles.mobileStationFooter}>
          {selectedStation ? (
            <Link
              href={`/stations/${selectedStation}#station-timetable`}
              className={styles.mobileStationLink}
            >
              <Clock size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Timetable</span>
            </Link>
          ) : (
            <span className="type-small" style={{ color: "var(--text-2)" }}>
              Saved stations stay on device
            </span>
          )}
          <button
            type="button"
            className={styles.mobileStationSwitch}
            aria-expanded={mobileSheetOpen}
            onClick={openStationSheet}
          >
            <span>Switch station</span>
            <ChevronDown size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Desktop 4/8 split */}
      <div className={styles.layoutGrid}>
        <aside className={styles.desktopSidebar} aria-label="Saved stations">
          <div className={styles.sidebarHeader}>
            <h2 className="type-subheading">Saved stations</h2>
            <Button variant="quiet" onClick={() => setEditMode((v) => !v)}>
              {editMode ? "Done" : "Edit"}
            </Button>
          </div>

          {renderEditableList()}

          <div className={styles.addPickerWrap}>
            <StationPicker
              label="Add station"
              placeholder="Search stations"
              excludeStationIds={savedStations}
              onSelect={(id) => {
                addSavedStation(id);
                setSelectedStation(id);
              }}
            />
          </div>
        </aside>

        <section className={styles.boardCol} aria-label="Selected station board">
          {selectedStation && (
            <div className={styles.boardCard}>
              <div className={styles.boardHeader}>
                <h2 className="type-heading">{getStationName(selectedStation)}</h2>
                <Link
                  href={`/stations/${selectedStation}#station-timetable`}
                  className={styles.desktopTimetableBtn}
                >
                  <Clock size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>Timetable</span>
                </Link>
              </div>
              <DepartureBoard stationId={selectedStation} />
            </div>
          )}
        </section>
      </div>

      {/* Mobile Stations Sheet: switch, add, reorder, or remove */}
      <BottomSheet
        open={mobileSheetOpen}
        onClose={() => {
          setMobileSheetOpen(false);
          setEditMode(false);
        }}
        title="Saved stations"
        headerAction={
          <Button variant="quiet" onClick={() => setEditMode((v) => !v)}>
            {editMode ? "Done" : "Edit"}
          </Button>
        }
      >
        {renderEditableList()}
        <div className={styles.addPickerWrap}>
          <StationPicker
            label="Add station"
            placeholder="Search stations"
            excludeStationIds={savedStations}
            onSelect={(id) => {
              addSavedStation(id);
              setSelectedStation(id);
              setMobileSheetOpen(false);
            }}
          />
        </div>
        <div>
          <Link
            href="/stations"
            className="type-small-strong hairline-link"
            onClick={() => setMobileSheetOpen(false)}
          >
            Browse all stations
          </Link>
        </div>
      </BottomSheet>
    </div>
  );
}
