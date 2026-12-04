"use client";

import type { StationId } from "@tidebound/bart-data";
import {
  DEFAULT_SYNC_PADDING,
  type SyncAvailabilityResult,
  type SyncPadding,
} from "@tidebound/bart-math";
import { ChevronDown, ChevronUp } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { SyncAvailabilityNotice, SyncRoomPreviewCard } from "@/components/transit/SyncComponents";
import { Button, ButtonLink } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { SignalGlyph } from "@/components/ui/SignalGlyph";
import { StationPicker } from "@/components/ui/StationPicker";
import { TextInput } from "@/components/ui/TextInput";
import {
  ApiError,
  checkSyncAvailability,
  createSyncSession,
  getSyncSession,
  joinSyncSession,
  planSyncSession,
} from "@/lib/api";
import { formatEpochClockTime, formatShareCode, normalizeShareCodeInput } from "@/lib/format";
import { SAMPLE_DATA_ONLY, SYNC_PREVIEW_LINKS } from "@/lib/mock-data";
import { useActiveSync, usePreferences } from "@/lib/preferences";
import { unregisterSyncPush } from "@/lib/push";
import { clearStoredRiderId, writeStoredRiderId } from "@/lib/sync-storage";
import type { SyncSession } from "@/lib/types";

import styles from "./SyncHomeView.module.css";

function parsePaddingLabel(raw: string): SyncPadding {
  const m = /(\d+)\D+(\d+)/.exec(raw);
  if (!m) return { ...DEFAULT_SYNC_PADDING };
  const minMinutes = Math.max(0, Math.min(30, Number(m[1])));
  const maxMinutes = Math.max(1, minMinutes, Math.min(60, Number(m[2])));
  return { minMinutes, maxMinutes };
}

export function SyncHomeView() {
  const router = useRouter();
  const { setActiveSync, clearActiveSync, showToast } = usePreferences();
  const activeSync = useActiveSync();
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
  const [startAvailability, setStartAvailability] = useState<SyncAvailabilityResult | null>(null);

  // Join with a code form
  const [rawCode, setRawCode] = useState("");
  const [joinOrigin, setJoinOrigin] = useState<StationId | null>("HAYW");
  const [joinName, setJoinName] = useState("");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joinBusy, setJoinBusy] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<"idle" | "loading" | "not-found" | "loaded">(
    "idle",
  );
  const [previewSession, setPreviewSession] = useState<SyncSession | null>(null);
  const [joinAvailability, setJoinAvailability] = useState<SyncAvailabilityResult | null>(null);

  const normalizedCode = normalizeShareCodeInput(rawCode);
  const codeValid = normalizedCode.length === 6;

  useEffect(() => {
    if (SAMPLE_DATA_ONLY || !startOrigin) {
      setStartAvailability(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void checkSyncAvailability({
        origin: startOrigin,
        destination: startDest ?? undefined,
        nexusHint: nexusHint ?? undefined,
        signal: controller.signal,
      })
        .then((res) => setStartAvailability({ canProceed: res.canProceed, issues: res.issues }))
        .catch(() => {
          // Offline / network blips leave submit enabled for fallback handling.
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [nexusHint, startDest, startOrigin]);

  useEffect(() => {
    if (SAMPLE_DATA_ONLY || !codeValid) {
      setPreviewStatus("idle");
      setPreviewSession(null);
      return;
    }
    setPreviewStatus("loading");
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void getSyncSession(normalizedCode, { signal: controller.signal })
        .then((res) => {
          setPreviewSession(res.session);
          setPreviewStatus("loaded");
        })
        .catch((err: unknown) => {
          if (err instanceof ApiError && err.status === 404) {
            setPreviewSession(null);
            setPreviewStatus("not-found");
          } else if (!controller.signal.aborted) {
            setPreviewStatus("idle");
          }
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [codeValid, normalizedCode]);

  useEffect(() => {
    if (
      SAMPLE_DATA_ONLY ||
      !codeValid ||
      !joinOrigin ||
      previewStatus !== "loaded" ||
      !previewSession ||
      previewSession.riders.length >= 4
    ) {
      setJoinAvailability(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void checkSyncAvailability({
        origin: joinOrigin,
        code: normalizedCode,
        signal: controller.signal,
      })
        .then((res) => setJoinAvailability({ canProceed: res.canProceed, issues: res.issues }))
        .catch(() => {});
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [codeValid, joinOrigin, normalizedCode, previewSession, previewStatus]);

  const handleStart = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!startOrigin) {
      setStartError("Pick your starting station.");
      return;
    }
    setStartError(null);

    if (SAMPLE_DATA_ONLY) {
      const targetCode = "W8T2N9";
      writeStoredRiderId(targetCode, "rider-you");
      setActiveSync(targetCode, Date.now() + 4 * 3600_000);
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
      writeStoredRiderId(res.session.code, res.riderId);
      setActiveSync(res.session.code, res.session.expiresAtMs);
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
      writeStoredRiderId(normalizedCode, "rider-maya");
      const resolvedDest = normalizedCode === "W8T2N9" ? "K7P4M2" : normalizedCode;
      setActiveSync(resolvedDest, Date.now() + 4 * 3600_000);
      router.push(`/sync/${resolvedDest}`);
      return;
    }

    setJoinBusy(true);
    try {
      const joined = await joinSyncSession(normalizedCode, {
        origin: joinOrigin,
        label: joinName.trim() || undefined,
      });
      writeStoredRiderId(normalizedCode, joined.riderId);
      setActiveSync(joined.session.code, joined.session.expiresAtMs);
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

      {activeSync && (
        <section className={styles.resumeBanner} aria-label="Active sync">
          <div className={styles.resumeMeta}>
            <div className={styles.resumeTitleRow}>
              <SignalGlyph tone="fine" size={9} />
              <span className="type-body-strong tnum">
                Active sync {formatShareCode(activeSync.code)}
              </span>
            </div>
            <span className="type-small" style={{ color: "var(--text-2)" }}>
              Expires at {formatEpochClockTime(activeSync.expiresAtMs)}
            </span>
          </div>
          <div className={styles.resumeActions}>
            <ButtonLink href={`/sync/${activeSync.code}`} variant="primary">
              Resume
            </ButtonLink>
            <Button
              variant="quiet"
              onClick={() => {
                if (!SAMPLE_DATA_ONLY) {
                  void unregisterSyncPush(activeSync.code);
                }
                clearStoredRiderId(activeSync.code);
                clearActiveSync(activeSync.code);
                showToast("Left sync");
              }}
            >
              Leave
            </Button>
          </div>
        </section>
      )}

      <div className={styles.mobileTabs}>
        <SegmentedControl
          ariaLabel="Sync action"
          options={[
            { value: "start", label: "Start" },
            { value: "join", label: "Join" },
          ]}
          value={mobileTab}
          onChange={(val) => setMobileTab(val as "start" | "join")}
          className={styles.mobileSegmented}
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

          <SyncAvailabilityNotice
            availability={startAvailability}
            onUseStation={(id) => {
              setStartOrigin(id);
              setStartError(null);
            }}
            onUseNexus={(id) => {
              setNexusHint(id);
              if (id !== null) setMoreOpen(true);
            }}
          />

          {startError && (
            <p className="type-small" style={{ color: "var(--signal-critical)" }} role="alert">
              {startError}
            </p>
          )}

          <div className={styles.panelAction}>
            <Button
              type="submit"
              variant="primary"
              mobileLarge
              disabled={startBusy || (startAvailability !== null && !startAvailability.canProceed)}
            >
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
              <SyncRoomPreviewCard
                status={previewStatus}
                code={normalizedCode}
                session={previewSession}
              />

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

              <SyncAvailabilityNotice
                availability={joinAvailability}
                onUseStation={(id) => {
                  setJoinOrigin(id);
                  setJoinError(null);
                }}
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
              disabled={
                joinBusy ||
                previewStatus === "not-found" ||
                (previewSession !== null && previewSession.riders.length >= 4) ||
                (joinAvailability !== null && !joinAvailability.canProceed)
              }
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
