"use client";

import type { StationId } from "@baybound/bart-data";
import { DEFAULT_SYNC_PADDING } from "@baybound/bart-math";
import { STORAGE_KEYS } from "@baybound/bart-ui";
import { ChevronDown, ChevronUp } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { StationPicker } from "@/components/ui/StationPicker";
import { TextInput } from "@/components/ui/TextInput";
import { normalizeShareCodeInput } from "@/lib/format";
import { MOCK_SYNC_SESSIONS, SYNC_PREVIEW_LINKS } from "@/lib/mock-data";

import styles from "./SyncHomeView.module.css";

export function SyncHomeView() {
  const router = useRouter();

  // Start a sync form
  const [startOrigin, setStartOrigin] = useState<StationId | null>("FRMT");
  const [startName, setStartName] = useState("");
  const [startDest, setStartDest] = useState<StationId | null>("EMBR");
  const [moreOpen, setMoreOpen] = useState(false);
  const [nexusHint, setNexusHint] = useState<StationId | null>(null);
  const [paddingLabel, setPaddingLabel] = useState(
    `${DEFAULT_SYNC_PADDING.minMinutes}–${DEFAULT_SYNC_PADDING.maxMinutes} min`,
  );
  const [startError, setStartError] = useState<string | null>(null);

  // Join with a code form
  const [rawCode, setRawCode] = useState("");
  const [joinOrigin, setJoinOrigin] = useState<StationId | null>("HAYW");
  const [joinName, setJoinName] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);

  const normalizedCode = normalizeShareCodeInput(rawCode);
  const codeValid = normalizedCode.length === 6;

  const handleStart = (e: React.FormEvent) => {
    e.preventDefault();
    if (!startOrigin) {
      setStartError("Pick your starting station.");
      return;
    }
    setStartError(null);
    const targetCode = "W8T2N9";
    try {
      const stored = JSON.parse(
        window.localStorage.getItem(STORAGE_KEYS.syncRiders) ?? "{}",
      ) as Record<string, string>;
      stored[targetCode] = "rider-you";
      window.localStorage.setItem(STORAGE_KEYS.syncRiders, JSON.stringify(stored));
    } catch {
      // Ignore
    }
    router.push(`/sync/${targetCode}`);
  };

  const handleJoin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!codeValid) {
      setJoinError("Enter a six-character sync code.");
      return;
    }
    if (!joinOrigin) {
      setJoinError("Pick your starting station.");
      return;
    }
    setJoinError(null);
    const targetCode = MOCK_SYNC_SESSIONS[normalizedCode] ? normalizedCode : normalizedCode;
    try {
      const stored = JSON.parse(
        window.localStorage.getItem(STORAGE_KEYS.syncRiders) ?? "{}",
      ) as Record<string, string>;
      stored[targetCode] = "rider-maya";
      window.localStorage.setItem(STORAGE_KEYS.syncRiders, JSON.stringify(stored));
    } catch {
      // Ignore
    }
    // DESIGN.md §11.2 #4: joiner's client plans right away and lands directly in the planned state.
    const resolvedDest = targetCode === "W8T2N9" ? "K7P4M2" : targetCode;
    router.push(`/sync/${resolvedDest}`);
  };

  return (
    <div className={`container ${styles.page}`}>
      <header className={styles.pageHeader}>
        <h1 className="type-title">Train Sync</h1>
        <p className="type-body" style={{ color: "var(--text-2)", maxWidth: "60ch" }}>
          Two riders from different stations end up on the same train, with live re-planning when
          delays happen.
        </p>
      </header>

      <div className={styles.panelsGrid}>
        {/* Start a sync */}
        <form onSubmit={handleStart} className={styles.panel}>
          <h2 className="type-heading">Start a sync</h2>

          <StationPicker
            label="Your station"
            value={startOrigin}
            onSelect={(id) => {
              setStartOrigin(id);
              setStartError(null);
            }}
          />

          <TextInput
            label="Your name"
            placeholder="Shown to your friend"
            value={startName}
            onChange={(e) => setStartName(e.target.value)}
          />

          <StationPicker
            label="Where are you going"
            placeholder="Search destination (optional)"
            value={startDest}
            allowClear
            onClear={() => setStartDest(null)}
            onSelect={(id) => setStartDest(id)}
          />

          <div>
            <Button
              variant="quiet"
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              style={{ paddingInline: 0 }}
            >
              <span>More options</span>
              {moreOpen ? (
                <ChevronUp size={16} strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
              )}
            </Button>

            {moreOpen && (
              <div className={styles.moreOptions}>
                <StationPicker
                  label="Meeting station (optional)"
                  placeholder="Any best transfer station"
                  value={nexusHint}
                  allowClear
                  onClear={() => setNexusHint(null)}
                  onSelect={(id) => setNexusHint(id)}
                />

                <TextInput
                  label="Buffer at meeting station"
                  value={paddingLabel}
                  onChange={(e) => setPaddingLabel(e.target.value)}
                />
              </div>
            )}
          </div>

          {startError && (
            <p className="type-small" style={{ color: "var(--signal-critical)" }} role="alert">
              {startError}
            </p>
          )}

          <div className={styles.panelAction}>
            <Button type="submit" variant="primary" mobileLarge>
              Start a sync
            </Button>
          </div>
        </form>

        {/* Join with a code */}
        <form onSubmit={handleJoin} className={styles.panel}>
          <h2 className="type-heading">Join with a code</h2>

          <TextInput
            label="Sync code or link"
            placeholder="K7P 4M2"
            value={rawCode}
            onChange={(e) => {
              setRawCode(e.target.value);
              setJoinError(null);
            }}
            className="tnum"
          />

          {codeValid && (
            <>
              <StationPicker
                label="Your station"
                value={joinOrigin}
                onSelect={(id) => {
                  setJoinOrigin(id);
                  setJoinError(null);
                }}
              />

              <TextInput
                label="Your name"
                placeholder="Shown to your friend"
                value={joinName}
                onChange={(e) => setJoinName(e.target.value)}
              />
            </>
          )}

          {joinError && (
            <p className="type-small" style={{ color: "var(--signal-critical)" }} role="alert">
              {joinError}
            </p>
          )}

          <div className={styles.panelAction}>
            <Button type="submit" variant={codeValid ? "primary" : "secondary"} mobileLarge>
              Join
            </Button>
          </div>
        </form>
      </div>

      {/* Design-state preview links for rapid fixture inspection */}
      <section className={styles.previewStrip} aria-label="Sync UI state previews">
        <span className="type-small" style={{ color: "var(--text-3)" }}>
          UI state previews
        </span>
        <div className={styles.previewLinks}>
          {SYNC_PREVIEW_LINKS.map((item) => (
            <Link key={item.code} href={`/sync/${item.code}`} className="type-small hairline-link">
              {item.label}
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}
