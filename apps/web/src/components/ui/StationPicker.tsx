"use client";

import type { Station, StationId } from "@tidebound/bart-data";
import { X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { getPickerStations, getStationName, lineById } from "@/lib/bart-static";
import { usePreferences } from "@/lib/preferences";

import { IconButton } from "./Button";
import { LineTag } from "./LineTag";
import styles from "./StationPicker.module.css";

export interface StationPickerProps {
  label?: string;
  placeholder?: string;
  value?: StationId | null;
  onSelect: (stationId: StationId) => void;
  id?: string;
  excludeStationIds?: readonly StationId[];
  allowClear?: boolean;
  onClear?: () => void;
}

interface FlatOption {
  station: Station;
  group: "Saved" | "Recent" | "All stations";
}

export function StationPicker({
  label = "Station",
  placeholder = "Search stations",
  value = null,
  onSelect,
  id,
  excludeStationIds = [],
  allowClear = false,
  onClear,
}: StationPickerProps) {
  const autoId = useId();
  const inputId = id ?? `station-picker-${autoId}`;
  const listboxId = `station-listbox-${autoId}`;

  const { savedStations, recentStations, recordRecentStation } = usePreferences();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(value ? getStationName(value) : "");
  const [activeIndex, setActiveIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Sync displayed name when external controlled value changes while closed.
  useEffect(() => {
    if (!open) {
      setQuery(value ? getStationName(value) : "");
    }
  }, [value, open]);

  // Close desktop popover on outside click.
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery(value ? getStationName(value) : "");
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [open, value]);

  // Filter query: if user has opened picker with exact current station name, show full list until they edit.
  const effectiveQuery = useMemo(() => {
    if (value && query === getStationName(value)) return "";
    return query;
  }, [query, value]);

  const flatOptions = useMemo<FlatOption[]>(() => {
    const excludeSet = new Set(excludeStationIds);
    const groups = getPickerStations({
      savedIds: savedStations,
      recentIds: recentStations,
      query: effectiveQuery,
    });

    const out: FlatOption[] = [];
    for (const st of groups.saved) {
      if (!excludeSet.has(st.id)) out.push({ station: st, group: "Saved" });
    }
    for (const st of groups.recent) {
      if (!excludeSet.has(st.id)) out.push({ station: st, group: "Recent" });
    }
    for (const st of groups.matches) {
      if (!excludeSet.has(st.id)) out.push({ station: st, group: "All stations" });
    }
    return out;
  }, [effectiveQuery, excludeStationIds, recentStations, savedStations]);

  useEffect(() => {
    setActiveIndex(0);
  }, [effectiveQuery, open]);

  const handleSelectStation = useCallback(
    (st: Station) => {
      recordRecentStation(st.id);
      setQuery(st.name);
      setOpen(false);
      onSelect(st.id);
    },
    [onSelect, recordRecentStation],
  );

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      setOpen(true);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (flatOptions.length === 0 ? 0 : (prev + 1) % flatOptions.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) =>
        flatOptions.length === 0 ? 0 : (prev - 1 + flatOptions.length) % flatOptions.length,
      );
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      const chosen = flatOptions[activeIndex];
      if (chosen) {
        handleSelectStation(chosen.station);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
      setQuery(value ? getStationName(value) : "");
      inputRef.current?.blur();
    }
  };

  const renderOptionsList = (mobileSheet: boolean) => {
    if (flatOptions.length === 0) {
      return (
        <div className={styles.emptyState}>
          <p className="type-small" style={{ color: "var(--text-2)" }}>
            No stations match &ldquo;{effectiveQuery}&rdquo;.
          </p>
          <Link
            href="/stations"
            className={`type-small-strong hairline-link ${styles.browseLink}`}
            onClick={() => setOpen(false)}
          >
            Browse all stations
          </Link>
        </div>
      );
    }

    let lastGroup: string | null = null;
    return (
      <ul
        id={mobileSheet ? `${listboxId}-mobile` : listboxId}
        role="listbox"
        aria-label={label}
        className={styles.listbox}
      >
        {flatOptions.map((item, idx) => {
          const showGroup = item.group !== lastGroup;
          lastGroup = item.group;
          const isSelected = value === item.station.id;
          const isActive = idx === activeIndex;
          const railLineIds = item.station.lines.filter(
            (lid) => lineById.get(lid)?.kind === "rail",
          );

          return (
            <li key={item.station.id} role="presentation">
              {showGroup && (
                <div className={`type-small ${styles.groupHeader}`} aria-hidden="true">
                  {item.group}
                </div>
              )}
              <button
                type="button"
                id={`${listboxId}-opt-${item.station.id}`}
                role="option"
                aria-selected={isSelected}
                className={`${styles.option} ${isActive ? styles.optionActive : ""} ${isSelected ? styles.optionSelected : ""}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelectStation(item.station);
                }}
              >
                <span className={styles.optionName}>
                  <span className="type-body-strong">{item.station.name}</span>
                  <span className="type-small" style={{ color: "var(--text-3)" }}>
                    {item.station.id}
                  </span>
                </span>
                <span className={styles.optionLines}>
                  {railLineIds.map((lid) => (
                    <LineTag key={lid} lineId={lid} variant="bar" />
                  ))}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  };

  const activeOptionId =
    open && flatOptions[activeIndex]
      ? `${listboxId}-opt-${flatOptions[activeIndex]!.station.id}`
      : undefined;

  return (
    <div ref={containerRef} className={styles.wrapper}>
      {label && (
        <label htmlFor={inputId} className={styles.label}>
          {label}
        </label>
      )}
      <div className={styles.inputWrap}>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          placeholder={placeholder}
          value={query}
          className={styles.input}
          onFocus={() => {
            setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleKeyDown}
        />
        {allowClear && value && (
          <button
            type="button"
            aria-label={`Clear ${label.toLowerCase()}`}
            className={styles.clearBtn}
            onClick={() => {
              setQuery("");
              onClear?.();
              inputRef.current?.focus();
            }}
          >
            <X size={16} strokeWidth={1.5} />
          </button>
        )}
      </div>

      {/* Desktop popover */}
      {open && <div className={styles.desktopPopover}>{renderOptionsList(false)}</div>}

      {/* Mobile full-screen sheet */}
      {open && (
        <div className={styles.mobileSheet} role="dialog" aria-modal="true" aria-label={label}>
          <div className={styles.mobileSheetHeader}>
            <input
              type="text"
              autoFocus
              aria-label={label}
              placeholder={placeholder}
              value={query}
              className={styles.input}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleKeyDown}
            />
            <IconButton
              aria-label="Close station search"
              onClick={() => {
                setOpen(false);
                setQuery(value ? getStationName(value) : "");
              }}
            >
              <X size={20} strokeWidth={1.5} />
            </IconButton>
          </div>
          <div className={styles.mobileSheetBody}>{renderOptionsList(true)}</div>
        </div>
      )}
    </div>
  );
}
