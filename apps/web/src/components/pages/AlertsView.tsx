"use client";

import type { StationId } from "@baybound/bart-data";
import { EMPTY_COPY } from "@baybound/bart-ui";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { AlertCard } from "@/components/transit/AlertCard";
import { FilterChip } from "@/components/ui/FilterChip";
import { LineTag } from "@/components/ui/LineTag";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { StationPicker } from "@/components/ui/StationPicker";
import { railLines, stationById } from "@/lib/bart-static";
import { formatEpochClockTime } from "@/lib/format";
import { useLiveData } from "@/lib/live-data";

import styles from "./AlertsView.module.css";

type AlertFilterType = "all" | "gtfs-rt" | "elevator";

const TYPE_OPTIONS = [
  { value: "all", label: "All" },
  { value: "gtfs-rt", label: "Service" },
  { value: "elevator", label: "Elevators" },
] as const;

export function AlertsView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { alerts, snapshot } = useLiveData();

  const paramType = searchParams.get("type");
  const paramLine = searchParams.get("line");
  const paramStation = searchParams.get("station")?.toUpperCase() ?? null;

  const [sourceFilter, setSourceFilter] = useState<AlertFilterType>(
    paramType === "gtfs-rt" || paramType === "elevator" ? paramType : "all",
  );
  const [lineFilter, setLineFilter] = useState<string | null>(paramLine);
  const [stationFilter, setStationFilter] = useState<StationId | null>(
    paramStation && stationById.has(paramStation) ? paramStation : null,
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (sourceFilter !== "all") params.set("type", sourceFilter);
    if (lineFilter) params.set("line", lineFilter);
    if (stationFilter) params.set("station", stationFilter);
    const qs = params.toString();
    router.replace(qs ? `/alerts?${qs}` : "/alerts", { scroll: false });
  }, [lineFilter, router, sourceFilter, stationFilter]);

  const filteredAlerts = useMemo(() => {
    return alerts
      .filter((alert) => {
        if (sourceFilter !== "all" && alert.source !== sourceFilter) return false;
        if (lineFilter && !alert.affectedLineIds.includes(lineFilter)) return false;
        if (stationFilter && !alert.affectedStationIds.includes(stationFilter)) return false;
        return true;
      })
      .sort((a, b) => {
        // Service alerts first, then most recent active period.
        if (a.source !== b.source) {
          return a.source === "gtfs-rt" ? -1 : 1;
        }
        const aTime = a.activePeriods[0]?.startEpochSec ?? 0;
        const bTime = b.activePeriods[0]?.startEpochSec ?? 0;
        return bTime - aTime;
      });
  }, [alerts, lineFilter, sourceFilter, stationFilter]);

  const checkedTime = snapshot.updatedAtMs
    ? formatEpochClockTime(snapshot.updatedAtMs)
    : "Checking now";

  return (
    <div className={`container ${styles.page}`}>
      <header className={styles.header}>
        <h1 className="type-title">Alerts</h1>
        <p className="type-small tnum" style={{ color: "var(--text-3)" }}>
          Checked at {checkedTime}
        </p>
      </header>

      <div className={styles.filtersBlock}>
        <div className={styles.topFilters}>
          <SegmentedControl
            ariaLabel="Alert source"
            options={TYPE_OPTIONS}
            value={sourceFilter}
            onChange={(val) => setSourceFilter(val as AlertFilterType)}
          />

          <div className={styles.stationFilterWrap}>
            <StationPicker
              label=""
              placeholder="Filter by station (optional)"
              value={stationFilter}
              allowClear
              onClear={() => setStationFilter(null)}
              onSelect={(id) => setStationFilter(id)}
            />
          </div>
        </div>

        <div className={styles.lineChipsRow} role="group" aria-label="Filter alerts by line">
          {railLines.map((line) => {
            const active = lineFilter === line.id;
            return (
              <FilterChip
                key={line.id}
                selected={active}
                onClick={() => setLineFilter(active ? null : line.id)}
              >
                <LineTag lineId={line.id} variant="full" />
              </FilterChip>
            );
          })}
        </div>
      </div>

      {filteredAlerts.length === 0 ? (
        <p className="type-body" style={{ color: "var(--text-2)" }}>
          {EMPTY_COPY.noAlerts}
        </p>
      ) : (
        <div className={styles.alertsStack}>
          {filteredAlerts.map((alert) => (
            <AlertCard key={alert.id} alert={alert} />
          ))}
        </div>
      )}
    </div>
  );
}
