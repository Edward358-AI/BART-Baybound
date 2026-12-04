"use client";

import type { Station, StationId } from "@tidebound/bart-data";
import { X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import { getPickerStations, getStationName, lineById } from "@/lib/bart-static";
import { usePreferences } from "@/lib/preferences";

import { BottomSheet } from "./BottomSheet";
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
  const sheetTitle = label.trim() || "Station";

  const { savedStations, recentStations, recordRecentStation } = usePreferences();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const sheetInputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);

  const selectedName = value ? getStationName(value) : "";

  const openSheet = useCallback((initialQuery = "") => {
    setQuery(initialQuery);
    setActiveIndex(0);
    setOpen(true);
  }, []);

  const closeSheet = useCallback(() => {
    setOpen(false);
    setQuery("");
    requestAnimationFrame(() => {
      triggerRef.current?.focus();
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      const input = sheetInputRef.current;
      if (input) {
        input.focus();
        const len = input.value.length;
        input.setSelectionRange(len, len);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const flatOptions = useMemo<FlatOption[]>(() => {
    const excludeSet = new Set(excludeStationIds);
    const groups = getPickerStations({
      savedIds: savedStations,
      recentIds: recentStations,
      query,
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
  }, [excludeStationIds, query, recentStations, savedStations]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open || !listboxRef.current) return;
    const active = flatOptions[activeIndex];
    if (!active) return;
    const el = document.getElementById(`${listboxId}-opt-${active.station.id}`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, flatOptions, listboxId, open]);

  const handleSelectStation = useCallback(
    (st: Station) => {
      recordRecentStation(st.id);
      setOpen(false);
      setQuery("");
      onSelect(st.id);
      requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    },
    [onSelect, recordRecentStation],
  );

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      openSheet("");
      return;
    }
    if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      openSheet(e.key);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (flatOptions.length === 0 ? 0 : (prev + 1) % flatOptions.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) =>
        flatOptions.length === 0 ? 0 : (prev - 1 + flatOptions.length) % flatOptions.length,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      const chosen = flatOptions[activeIndex];
      if (chosen) {
        handleSelectStation(chosen.station);
      }
    }
  };

  const activeOptionId =
    open && flatOptions[activeIndex]
      ? `${listboxId}-opt-${flatOptions[activeIndex]!.station.id}`
      : undefined;

  const renderOptionsList = () => {
    if (flatOptions.length === 0) {
      return (
        <div className={styles.emptyState}>
          <p className="type-small" style={{ color: "var(--text-2)" }}>
            No stations match &ldquo;{query}&rdquo;.
          </p>
          <Link
            href="/stations"
            className={`type-small-strong hairline-link ${styles.browseLink}`}
            onClick={() => {
              setOpen(false);
              setQuery("");
            }}
          >
            Browse all stations
          </Link>
        </div>
      );
    }

    let lastGroup: string | null = null;
    return (
      <ul
        ref={listboxRef}
        id={listboxId}
        role="listbox"
        aria-label={sheetTitle}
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
                onClick={() => handleSelectStation(item.station)}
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

  return (
    <div className={styles.wrapper}>
      {label && (
        <label htmlFor={inputId} className={styles.label}>
          {label}
        </label>
      )}
      <div className={styles.inputWrap}>
        <button
          ref={triggerRef}
          id={inputId}
          type="button"
          role="combobox"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          aria-label={!label ? placeholder : undefined}
          className={`${styles.trigger} ${allowClear && value ? styles.triggerWithClear : ""}`}
          onClick={() => openSheet("")}
          onKeyDown={handleTriggerKeyDown}
        >
          <span className={selectedName ? styles.triggerValue : styles.triggerPlaceholder}>
            {selectedName || placeholder}
          </span>
        </button>
        {allowClear && value && (
          <button
            type="button"
            aria-label={`Clear ${sheetTitle.toLowerCase()}`}
            className={styles.clearBtn}
            onClick={() => {
              setQuery("");
              onClear?.();
              triggerRef.current?.focus();
            }}
          >
            <X size={16} strokeWidth={1.5} />
          </button>
        )}
      </div>

      <BottomSheet
        open={open}
        onClose={closeSheet}
        title={sheetTitle}
        flushBody
        subheader={
          <div className={styles.sheetSearchWrap}>
            <input
              ref={sheetInputRef}
              type="text"
              autoFocus
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              aria-autocomplete="list"
              aria-label={`Search ${sheetTitle.toLowerCase()}`}
              placeholder={placeholder}
              value={query}
              className={`${styles.input} ${query ? styles.inputWithClear : ""}`}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={handleSearchKeyDown}
            />
            {query && (
              <button
                type="button"
                aria-label="Clear search"
                className={styles.clearBtn}
                onClick={() => {
                  setQuery("");
                  sheetInputRef.current?.focus();
                }}
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            )}
          </div>
        }
      >
        <div className={styles.sheetListContainer}>{renderOptionsList()}</div>
      </BottomSheet>
    </div>
  );
}
