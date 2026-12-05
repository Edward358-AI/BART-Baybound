"use client";

import { EMPTY_COPY, getLineCssColor } from "@tidebound/bart-ui";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { Button } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChip";
import { LineTag } from "@/components/ui/LineTag";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { TextInput } from "@/components/ui/TextInput";
import { allStations, lineById, matchesStationQuery, railLines } from "@/lib/bart-static";
import type { LineStationOrder } from "@/lib/bart-timetable";
import {
  readPageSlice,
  readTextDraft,
  subscribeTextDraftReset,
  writePageSlice,
  writeTextDraft,
} from "@/lib/page-state";
import { usePreferences } from "@/lib/preferences";

import styles from "./StationsDirectoryView.module.css";

const MODE_OPTIONS = [
  { value: "az", label: "A–Z" },
  { value: "line", label: "By line" },
] as const;

export function StationsDirectoryView({
  lineOrders,
}: {
  lineOrders: Record<string, LineStationOrder>;
}) {
  const { isStationSaved, hydrated } = usePreferences();

  const [query, setQuery] = useState("");
  const [viewMode, setViewMode] = useState<"az" | "line">("az");
  const [selectedLineId, setSelectedLineId] = useState<string>(railLines[0]?.id ?? "yellow");
  const [reversed, setReversed] = useState(false);
  const [stateRestored, setStateRestored] = useState(false);

  useEffect(() => {
    const saved = readPageSlice("stations");
    if (saved) {
      if (saved.viewMode === "az" || saved.viewMode === "line") setViewMode(saved.viewMode);
      if (typeof saved.selectedLineId === "string" && lineOrders[saved.selectedLineId]) {
        setSelectedLineId(saved.selectedLineId);
      }
      if (typeof saved.reversed === "boolean") setReversed(saved.reversed);
    }
    const textDraft = readTextDraft("stations");
    if (textDraft) {
      setQuery(textDraft.query);
    }
    setStateRestored(true);
  }, [lineOrders]);

  useEffect(() => {
    if (!stateRestored) return;
    writePageSlice("stations", { viewMode, selectedLineId, reversed });
  }, [reversed, selectedLineId, stateRestored, viewMode]);

  useEffect(() => {
    if (!stateRestored) return;
    writeTextDraft("stations", { query });
  }, [query, stateRestored]);

  useEffect(() => subscribeTextDraftReset(() => setQuery("")), []);

  const groupedStations = useMemo(() => {
    const filtered = allStations.filter((st) => matchesStationQuery(st, query));
    const groups = new Map<string, typeof filtered>();

    for (const st of filtered) {
      const firstChar = st.name[0]?.toUpperCase() ?? "#";
      const key = /[0-9]/.test(firstChar) ? "0–9" : firstChar;
      const bucket = groups.get(key) ?? [];
      bucket.push(st);
      groups.set(key, bucket);
    }

    return Array.from(groups.entries());
  }, [query]);

  const activeOrder = lineOrders[selectedLineId];
  const orderedStations = useMemo(() => {
    const base = activeOrder?.stations ?? [];
    const list = reversed ? [...base].reverse() : base;
    return query.trim() ? list.filter((st) => matchesStationQuery(st, query)) : list;
  }, [activeOrder, query, reversed]);

  const activeLine = lineById.get(selectedLineId);
  const directionTitle = useMemo(() => {
    const list = reversed
      ? [...(activeOrder?.stations ?? [])].reverse()
      : (activeOrder?.stations ?? []);
    if (list.length >= 2) {
      return `${list[0]!.name} to ${list[list.length - 1]!.name}`;
    }
    return activeOrder?.direction0Name ?? "";
  }, [activeOrder, reversed]);

  return (
    <div className={`container ${styles.page}`}>
      <header className={styles.pageHeader}>
        <h1 className="type-title">Stations</h1>
        <p className="type-body" style={{ color: "var(--text-2)" }}>
          All {allStations.length} stations in the BART network.
        </p>
      </header>

      <div className={styles.controlsBar}>
        <div className={styles.searchWrap}>
          <TextInput
            aria-label="Filter stations"
            placeholder="Search stations"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <SegmentedControl
          ariaLabel="Station list grouping"
          options={MODE_OPTIONS}
          value={viewMode}
          onChange={(val) => setViewMode(val as "az" | "line")}
        />
      </div>

      {viewMode === "az" ? (
        groupedStations.length === 0 ? (
          <p className="type-body" style={{ color: "var(--text-2)" }}>
            No stations match &ldquo;{query}&rdquo;.
          </p>
        ) : (
          <div className={styles.groupsStack}>
            {groupedStations.map(([letter, list]) => (
              <section key={letter} aria-label={`Stations starting with ${letter}`}>
                <h2 className={`type-subheading ${styles.letterHeading}`}>{letter}</h2>
                <div className={styles.rowsList}>
                  {list.map((st) => {
                    const railLineIds = st.lines.filter(
                      (lid) => lineById.get(lid)?.kind === "rail",
                    );
                    const saved = hydrated && isStationSaved(st.id);
                    return (
                      <Link key={st.id} href={`/stations/${st.id}`} className={styles.stationRow}>
                        <div className={styles.stationLeft}>
                          <span className="type-body-strong">{st.name}</span>
                          {saved && (
                            <span className="type-small" style={{ color: "var(--text-3)" }}>
                              Saved
                            </span>
                          )}
                        </div>
                        <div className={styles.stationRight}>
                          {railLineIds.map((lid) => (
                            <LineTag key={lid} lineId={lid} variant="bar" />
                          ))}
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )
      ) : (
        <section className={styles.byLineSection} aria-label="Stations ordered by line">
          <div className={styles.lineChipsRow}>
            {railLines.map((line) => (
              <FilterChip
                key={line.id}
                selected={selectedLineId === line.id}
                onClick={() => {
                  setSelectedLineId(line.id);
                  setReversed(false);
                }}
              >
                <LineTag lineId={line.id} variant="full" />
              </FilterChip>
            ))}
          </div>

          <div className={styles.lineDirectionBar}>
            <span className="type-body-strong">{directionTitle}</span>
            <Button variant="quiet" onClick={() => setReversed((r) => !r)}>
              Reverse
            </Button>
          </div>

          {orderedStations.length === 0 ? (
            <p className="type-body" style={{ color: "var(--text-2)" }}>
              {EMPTY_COPY.noDeparturesAtPlatform}
            </p>
          ) : (
            <div className={styles.lineDiagram}>
              {orderedStations.map((st, idx) => {
                const isLast = idx === orderedStations.length - 1;
                const otherLines = st.lines.filter(
                  (lid) => lid !== selectedLineId && lineById.get(lid)?.kind === "rail",
                );
                const saved = hydrated && isStationSaved(st.id);

                return (
                  <Link key={st.id} href={`/stations/${st.id}`} className={styles.lineStopRow}>
                    <div className={styles.lineNodeCol} aria-hidden="true">
                      <span
                        className={
                          idx === 0 || isLast
                            ? styles.dotTerminal
                            : st.isTransfer
                              ? styles.dotTransfer
                              : styles.dotRegular
                        }
                      />
                      {!isLast && (
                        <span
                          className={styles.routeSegment}
                          style={{
                            backgroundColor: activeLine
                              ? getLineCssColor(activeLine.id, activeLine.color)
                              : "var(--text-1)",
                          }}
                        />
                      )}
                    </div>

                    <div className={styles.lineStopContent}>
                      <div className={styles.stationLeft}>
                        <span className="type-body-strong">{st.name}</span>
                        {saved && (
                          <span className="type-small" style={{ color: "var(--text-3)" }}>
                            Saved
                          </span>
                        )}
                      </div>
                      {otherLines.length > 0 && (
                        <div className={styles.stationRight}>
                          {otherLines.map((lid) => (
                            <LineTag key={lid} lineId={lid} variant="bar" />
                          ))}
                        </div>
                      )}
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
