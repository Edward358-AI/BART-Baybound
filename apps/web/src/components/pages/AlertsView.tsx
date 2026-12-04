"use client";

import type { StationId } from "@tidebound/bart-data";
import { EMPTY_COPY } from "@tidebound/bart-ui";
import { ExternalLink, SlidersHorizontal, X } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { AlertCard } from "@/components/transit/AlertCard";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { FilterChip } from "@/components/ui/FilterChip";
import { LineTag } from "@/components/ui/LineTag";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { StationPicker } from "@/components/ui/StationPicker";
import { getStationName, railLines, stationById } from "@/lib/bart-static";
import { formatEpochClockTime, splitAdvisoryTitle } from "@/lib/format";
import { useLiveData } from "@/lib/live-data";
import { SAMPLE_DATA_ONLY } from "@/lib/mock-data";
import { usePreferences } from "@/lib/preferences";
import {
  detectPushEnvironment,
  getExistingPushEndpoint,
  sendTestPushNotification,
  type PushEnvironment,
} from "@/lib/push";
import type { PlannedAdvisory } from "@/lib/types";

import styles from "./AlertsView.module.css";

type AlertFilterType = "all" | "gtfs-rt" | "elevator";

const TYPE_OPTIONS = [
  { value: "all", label: "All" },
  { value: "gtfs-rt", label: "Service" },
  { value: "elevator", label: "Elevators" },
] as const;

export function AlertsView() {
  const searchParams = useSearchParams();
  const { alerts, planned, snapshot, offline, alertsUpdatedAtMs } = useLiveData();
  const { hydrated, dismissedAlerts, dismissAlert } = usePreferences();

  // Visiting /alerts acknowledges active service advisories so the mobile bottom-tab dot clears
  // until a new advisory arrives, while still keeping all alerts visible on this page.
  useEffect(() => {
    if (!hydrated) return;
    for (const alert of alerts) {
      if (alert.source === "gtfs-rt" && !dismissedAlerts.includes(alert.id)) {
        dismissAlert(alert.id);
      }
    }
  }, [alerts, dismissAlert, dismissedAlerts, hydrated]);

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
  const [filterSheetOpen, setFilterSheetOpen] = useState(false);
  const [pushEnv, setPushEnv] = useState<PushEnvironment>("unsupported");
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(
    null,
  );

  useEffect(() => {
    setPushEnv(detectPushEnvironment());
    void getExistingPushEndpoint().then((ep) => {
      setPushSubscribed(Boolean(ep));
    });
  }, []);

  const handleSendTestPush = async () => {
    setPushBusy(true);
    setPushFeedback(null);
    const res = await sendTestPushNotification();
    setPushBusy(false);
    setPushEnv(detectPushEnvironment());
    if (res.ok) {
      setPushSubscribed(true);
      setPushFeedback({
        tone: "ok",
        text: "Test notification sent. Lock your screen or switch apps to verify.",
      });
    } else {
      setPushFeedback({ tone: "err", text: res.reason });
    }
  };

  const activeFilterCount = (lineFilter ? 1 : 0) + (stationFilter ? 1 : 0);

  useEffect(() => {
    const params = new URLSearchParams();
    if (sourceFilter !== "all") params.set("type", sourceFilter);
    if (lineFilter) params.set("line", lineFilter);
    if (stationFilter) params.set("station", stationFilter);
    const qs = params.toString();
    const target = qs ? `/alerts?${qs}` : "/alerts";
    if (window.location.pathname + window.location.search !== target) {
      window.history.replaceState(null, "", target);
    }
  }, [lineFilter, sourceFilter, stationFilter]);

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

  // BART's planned feeds carry no line or station data, so only the source filter applies.
  const filteredPlanned = planned.filter(
    (item) =>
      sourceFilter === "all" ||
      (sourceFilter === "gtfs-rt" ? item.kind === "service" : item.kind !== "service"),
  );

  const lastCheckedTs = alertsUpdatedAtMs ?? snapshot.updatedAtMs;
  const checkedText = offline
    ? lastCheckedTs
      ? `As of ${formatEpochClockTime(lastCheckedTs)}`
      : "Offline"
    : lastCheckedTs
      ? `Checked at ${formatEpochClockTime(lastCheckedTs)}`
      : "Checking now";

  return (
    <div className={`container ${styles.page}`}>
      <header className={styles.header}>
        <h1 className="type-title">Alerts</h1>
        <p className="type-small tnum" style={{ color: "var(--text-3)" }}>
          {checkedText}
        </p>
      </header>

      {/* Mobile: 1 compact row [All | Service | Elevators] + Filter button opening a BottomSheet */}
      <div className={styles.mobileFiltersBlock}>
        <div className={styles.mobileFilterTopRow}>
          <SegmentedControl
            ariaLabel="Alert source"
            options={TYPE_OPTIONS}
            value={sourceFilter}
            onChange={(val) => setSourceFilter(val as AlertFilterType)}
          />

          <Button
            variant="secondary"
            onClick={() => setFilterSheetOpen(true)}
            aria-expanded={filterSheetOpen}
          >
            <SlidersHorizontal size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>{activeFilterCount > 0 ? `Filter · ${activeFilterCount}` : "Filter"}</span>
          </Button>
        </div>

        {activeFilterCount > 0 && (
          <div className={styles.activeFiltersSummary}>
            {lineFilter && (
              <FilterChip selected onClick={() => setLineFilter(null)}>
                <LineTag lineId={lineFilter} variant="full" />
                <X size={12} strokeWidth={1.75} aria-hidden="true" />
              </FilterChip>
            )}
            {stationFilter && (
              <FilterChip selected onClick={() => setStationFilter(null)}>
                <span>{getStationName(stationFilter)}</span>
                <X size={12} strokeWidth={1.75} aria-hidden="true" />
              </FilterChip>
            )}
          </div>
        )}
      </div>

      {/* Desktop: inline filter bar + line chips (unchanged above 768px) */}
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

      <BottomSheet
        open={filterSheetOpen}
        onClose={() => setFilterSheetOpen(false)}
        title="Filter alerts"
        headerAction={
          activeFilterCount > 0 ? (
            <Button
              variant="quiet"
              onClick={() => {
                setLineFilter(null);
                setStationFilter(null);
              }}
            >
              Clear
            </Button>
          ) : undefined
        }
        footer={
          <Button variant="primary" mobileLarge onClick={() => setFilterSheetOpen(false)}>
            Done
          </Button>
        }
      >
        <StationPicker
          label="Station"
          placeholder="Filter by station (optional)"
          value={stationFilter}
          allowClear
          onClear={() => setStationFilter(null)}
          onSelect={(id) => setStationFilter(id)}
        />

        <div className={styles.sheetSection}>
          <span className="type-small" style={{ color: "var(--text-2)" }}>
            Line
          </span>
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
      </BottomSheet>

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

      {filteredPlanned.length > 0 && (
        <section className={styles.planned} aria-labelledby="planned-work-heading">
          <div className={styles.plannedHeader}>
            <h2
              id="planned-work-heading"
              className="type-subheading"
              style={{ color: "var(--text-2)" }}
            >
              Planned work
            </h2>
            <p className="type-small" style={{ color: "var(--text-3)" }}>
              Upcoming work BART has announced. Each one opens on bart.gov.
            </p>
          </div>
          <ul className={styles.plannedList}>
            {filteredPlanned.map((item) => {
              const { prefix, rest } = splitAdvisoryTitle(item.title);
              return (
                <li key={item.id} className={styles.plannedItem}>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    className={styles.plannedLink}
                  >
                    <div className={styles.plannedContent}>
                      <span className={styles.plannedTitle}>
                        {prefix && <strong className={styles.plannedPrefix}>{prefix}</strong>}
                        {prefix ? " " : ""}
                        {rest}
                      </span>
                      <span className={`type-small ${styles.plannedMeta}`}>
                        {plannedMeta(item)}
                      </span>
                    </div>
                    <ExternalLink
                      size={15}
                      strokeWidth={1.5}
                      className={styles.plannedExternalIcon}
                      aria-hidden="true"
                    />
                  </a>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {!SAMPLE_DATA_ONLY && (
        <section className={styles.pushCard} aria-labelledby="push-settings-heading">
          <div className={styles.pushHeader}>
            <div className={styles.pushCopy}>
              <h2 id="push-settings-heading" className="type-subheading">
                Background notifications
              </h2>
              <p className="type-small" style={{ color: "var(--text-2)" }}>
                {pushSubscribed
                  ? "Active on this device for stop alarms and Train Sync updates."
                  : pushEnv === "ios-install-required"
                    ? "Add Tidebound to your Home Screen in Safari (Share -> Add to Home Screen) to enable locked-screen alerts on iOS."
                    : pushEnv === "denied"
                      ? "Notifications are blocked in your browser settings."
                      : pushEnv === "unsupported"
                        ? "Background web push is not supported in this browser."
                        : "Enable locked-screen stop alarms and Train Sync updates on this device."}
              </p>
            </div>

            {pushEnv === "supported" && (
              <Button variant="secondary" onClick={handleSendTestPush} disabled={pushBusy}>
                {pushBusy ? "Sending..." : pushSubscribed ? "Send test alert" : "Enable & test"}
              </Button>
            )}
          </div>

          {pushFeedback && (
            <p
              className="type-small"
              role={pushFeedback.tone === "err" ? "alert" : "status"}
              style={{
                color: pushFeedback.tone === "err" ? "var(--signal-critical)" : "var(--text-1)",
              }}
            >
              {pushFeedback.text}
            </p>
          )}
        </section>
      )}
    </div>
  );
}

const POSTED_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function plannedMeta(item: PlannedAdvisory): string {
  const kind =
    item.kind === "elevator" ? "Elevators" : item.kind === "escalator" ? "Escalators" : "Service";
  return item.publishedDate
    ? `${kind}, posted ${POSTED_DATE.format(Date.parse(item.publishedDate))}`
    : kind;
}
