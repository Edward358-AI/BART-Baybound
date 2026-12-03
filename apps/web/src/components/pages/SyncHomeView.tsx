"use client";

import type { StationId } from "@tidebound/bart-data";
import { DEFAULT_SYNC_PADDING, type SyncPadding } from "@tidebound/bart-math";
import { STORAGE_KEYS } from "@tidebound/bart-ui";
import { ChevronDown, ChevronUp } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { StationPicker } from "@/components/ui/StationPicker";
import { TextInput } from "@/components/ui/TextInput";
import { ApiError, createSyncSession, joinSyncSession, planSyncSession } from "@/lib/api";
import { normalizeShareCodeInput } from "@/lib/format";
import { MOCK_SYNC_SESSIONS, SAMPLE_DATA_ONLY, SYNC_PREVIEW_LINKS } from "@/lib/mock-data";

import styles from "./SyncHomeView.module.css";

function parsePaddingLabel(raw: string): SyncPadding {
  const m = /(\d+)\D+(\d+)/.exec(raw);
  if (!m) return { ...DEFAULT_SYNC_PADDING };
  const minMinutes = Math.max(0, Math.min(30, Number(m[1])));
  const maxMinutes = Math.max(minMinutes, Math.min(60, Number(m[2])));
  return { minMinutes, maxMinutes };
}

function persistRiderId(code: string, riderId: string): void {
  try {
    const stored = JSON.parse(
      window.localStorage.getItem(STORAGE_KEYS.syncRiders) ?? "{}",
    ) as Record<string, string>;
    stored[code.toUpperCase()] = riderId;
    window.localStorage.setItem(STORAGE_KEYS.syncRiders, JSON.stringify(stored));
  } catch {
    // Ignore
  }
}

export function SyncHomeView() {
  const router = useRouter();
  const [mobileTab, setMobileTab] = useState<"start" | "join">("start");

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
  const [startBusy, setStartBusy] = useState(false);

  // Join with a code form
  const [rawCode, setRawCode] = useState("");
  const [joinOrigin, setJoinOrigin] = useState<StationId | null>("HAYW");
  const [joinName, setJoinName] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);

  const normalizedCode = normalizeShareCodeInput(rawCode);
  const codeValid = normalizedCode.length === 6;

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startOrigin) {
      setStartError("Pick your starting station.");
      return;
    }
    setStartError(null);

    if (SAMPLE_DATA_ONLY) {
      const targetCode = "W8T2N9";
      persistRiderId(targetCode, "rider-you");
      router.push(`/sync/${targetCode}`);
      return;
    }

    setStartBusy(true);
    try {
      const res = await createSyncSession({
        origin: startOrigin,
        label: startName.trim() || undefined,
        destination: startDest ?? undefined,
        nexusHint: nexusHint ?? undefined,
        padding: parsePaddingLabel(paddingLabel),
      });
      persistRiderId(res.session.code, res.riderId);
      router.push(`/sync/${res.session.code}`);
    } catch (err) {
      setStartBusy(false);
      setStartError(err instanceof ApiError ? err.message : "Could not start sync session.");
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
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

    if (SAMPLE_DATA_ONLY) {
      const targetCode = MOCK_SYNC_SESSIONS[normalizedCode] ? normalizedCode : normalizedCode;
      persistRiderId(targetCode, "rider-maya");
      const resolvedDest = targetCode === "W8T2N9" ? "K7P4M2" : targetCode;
      router.push(`/sync/${resolvedDest}`);
      return;
    }

    setJoinBusy(true);
    try {
      const joined = await joinSyncSession(normalizedCode, {
        origin: joinOrigin,
        label: joinName.trim() || undefined,
      });
      persistRiderId(normalizedCode, joined.riderId);
      // DESIGN.md §11.2 #4: joiner's client plans right away and lands directly in the planned state.
      await planSyncSession(normalizedCode);
      router.push(`/sync/${normalizedCode}`);
    } catch (err) {
      setJoinBusy(false);
      setJoinError(err instanceof ApiError ? err.message : "Could not join sync session.");
    }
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

      <div className={styles.mobileTabs}>
        <SegmentedControl
          ariaLabel="Sync action"
          options={[
            { value: "start", label: "Start" },
            { value: "join", label: "Join" },
          ]}
          value={mobileTab}
          onChange={(val) => setMobileTab(val as "start" | "join")}
        />
      </div>

      <div className={styles.panelsGrid}>
        {/* Start a sync */}
        <form
          onSubmit={handleStart}
          className={`${styles.panel} ${mobileTab !== "start" ? styles.panelHiddenMobile : ""}`}
        >
          <h2 className={`type-heading ${styles.panelTitle}`}>Start a sync</h2>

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
            <Button type="submit" variant="primary" mobileLarge disabled={startBusy}>
              {startBusy ? "Starting..." : "Start a sync"}
            </Button>
          </div>
        </form>

        {/* Join with a code */}
        <form
          onSubmit={handleJoin}
          className={`${styles.panel} ${mobileTab !== "join" ? styles.panelHiddenMobile : ""}`}
        >
          <h2 className={`type-heading ${styles.panelTitle}`}>Join with a code</h2>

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
            <Button
              type="submit"
              variant={codeValid ? "primary" : "secondary"}
              mobileLarge
              disabled={joinBusy}
            >
              {joinBusy ? "Joining..." : "Join"}
            </Button>
          </div>
        </form>
      </div>

      {/* Design-state preview links for rapid fixture inspection */}
      {SAMPLE_DATA_ONLY && (
        <section className={styles.previewStrip} aria-label="Sync UI state previews">
          <span className="type-small" style={{ color: "var(--text-3)" }}>
            UI state previews
          </span>
          <div className={styles.previewLinks}>
            {SYNC_PREVIEW_LINKS.map((item) => (
              <Link
                key={item.code}
                href={`/sync/${item.code}`}
                className="type-small hairline-link"
              >
                {item.label}
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
