"use client";

import { formatSyncBreakReason } from "@tidebound/bart-ui";
import { Check, Copy, Share2 } from "lucide-react";
import { useEffect, useState } from "react";

import { Button, IconButton } from "@/components/ui/Button";
import { ChangedValue } from "@/components/ui/ChangedValue";
import { SignalGlyph, type SignalTone } from "@/components/ui/SignalGlyph";
import { getStationName, lineById } from "@/lib/bart-static";
import { formatClockTime, formatEpochClockTime, formatShareCode } from "@/lib/format";
import { usePreferences } from "@/lib/preferences";
import { pickLocalRiderPlan, resolveBreakBannerActor } from "@/lib/sync-perspective";
import type { SyncSession } from "@/lib/types";

import styles from "./SyncComponents.module.css";

export function SyncStatusBanner({
  session,
  myRiderId,
  boardInMinutes,
  onFindNewPlan,
}: {
  session: SyncSession;
  myRiderId?: string | null;
  boardInMinutes?: number | null;
  onFindNewPlan?: () => void;
}) {
  const localPlan = pickLocalRiderPlan(session.itinerary, myRiderId);
  const firstLeg = localPlan?.legs[0];
  const originName = localPlan ? getStationName(localPlan.origin) : "";
  const lineName = firstLeg ? (lineById.get(firstLeg.lineId)?.name ?? firstLeg.lineId) : "";

  let tone: SignalTone = "muted";
  let headline = "Waiting for your friend";
  let supporting = "Send them the code below.";
  let borderColor = "var(--border-strong)";

  if (session.status === "SYNC_OK" && session.itinerary && localPlan && firstLeg) {
    tone = "fine";
    headline = "In sync";
    const mins =
      boardInMinutes ??
      Math.max(1, Math.round((localPlan.departureSec - session.itinerary.request.timeSec) / 60));
    supporting = `Board at ${originName} in ${mins} min, Platform ${firstLeg.originPlatformCode}.`;
    borderColor = "var(--border-strong)";
  } else if (session.status === "ADJUSTED" && localPlan && firstLeg) {
    tone = "attention";
    borderColor = "var(--signal-attention)";
    if (session.planChanged) {
      headline = "New train";
      supporting = `Board the ${formatClockTime(localPlan.departureSec)} ${lineName} line train at Platform ${firstLeg.originPlatformCode}.`;
    } else {
      headline = "Plan updated";
      const scheduled = formatClockTime(firstLeg.scheduledDepartureSec);
      const actual = formatClockTime(localPlan.departureSec);
      supporting = `Board at ${actual} instead of ${scheduled}. Same train as your friend.`;
    }
  } else if (session.status === "BROKEN") {
    tone = "critical";
    borderColor = "var(--signal-critical)";
    headline = "This plan no longer works";
    const reason = session.lastBreakReasons[0];
    if (reason) {
      const { isSelf, friendLabel } = resolveBreakBannerActor(session, myRiderId, reason);
      supporting = formatSyncBreakReason(reason.kind, {
        isSelf,
        stationName: reason.stationId ? getStationName(reason.stationId) : undefined,
        friendLabel,
      });
    } else {
      supporting = "A delay broke the connection.";
    }
  }

  return (
    <div
      className={styles.banner}
      style={{ borderColor }}
      role="status"
      aria-live={session.status === "BROKEN" ? "assertive" : "polite"}
    >
      <div className={styles.bannerTop}>
        <SignalGlyph tone={tone} size={11} />
        <h2 className="type-subheading">{headline}</h2>
      </div>
      <p className="type-small" style={{ color: "var(--text-2)" }}>
        {supporting}
      </p>
      {session.status === "BROKEN" && !session.brokenReplacementItinerary && onFindNewPlan && (
        <div style={{ paddingTop: "4px" }}>
          <Button variant="primary" onClick={onFindNewPlan}>
            Find a new plan
          </Button>
        </div>
      )}
    </div>
  );
}

export function SyncCountdown({
  minutes,
  stationName,
  platformCode,
  changed = false,
  changeTriggerKey,
}: {
  minutes: number;
  stationName: string;
  platformCode?: string;
  changed?: boolean;
  changeTriggerKey?: string | number;
}) {
  return (
    <div className={styles.countdownBlock}>
      <p className={styles.countdownHeadline}>
        <span className="type-heading">Board in </span>
        <ChangedValue changed={changed} triggerKey={changeTriggerKey}>
          <span className="type-numeric-xl tnum">{minutes}</span>
        </ChangedValue>
        <span className="type-small" style={{ color: "var(--text-2)" }}>
          {" "}
          min
        </span>
      </p>
      <p className="type-small" style={{ color: "var(--text-2)" }}>
        {stationName}
        {platformCode ? `, Platform ${platformCode}` : ""}
      </p>
    </div>
  );
}

export function ShareCard({
  code,
  expiresAtMs,
  collapsed = false,
}: {
  code: string;
  expiresAtMs: number;
  collapsed?: boolean;
}) {
  const { showToast } = usePreferences();
  const [canShare, setCanShare] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCanShare(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);

  const spacedCode = formatShareCode(code);
  const spokenCode = code.toUpperCase().split("").join(" ");

  const handleCopy = async () => {
    const shareUrl =
      typeof window !== "undefined" ? `${window.location.origin}/sync/${code}` : `/sync/${code}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      showToast("Link copied");
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      showToast("Link copied");
    }
  };

  const handleNativeShare = async () => {
    if (!navigator.share) return;
    try {
      await navigator.share({
        title: "Join my Tidebound sync",
        text: `Code ${spacedCode}. Pick your station and Tidebound puts you both on the same train.`,
        url: `${window.location.origin}/sync/${code}`,
      });
    } catch {
      // User dismissed share sheet.
    }
  };

  if (collapsed) {
    return (
      <div className={styles.shareCollapsed}>
        <span className="type-body-strong tnum">Code {spacedCode}</span>
        <IconButton aria-label="Copy link" onClick={handleCopy}>
          {copied ? <Check size={16} strokeWidth={1.5} /> : <Copy size={16} strokeWidth={1.5} />}
        </IconButton>
      </div>
    );
  }

  return (
    <section className={styles.shareCard} aria-label="Share sync code">
      <p className="type-small" style={{ color: "var(--text-2)" }}>
        Share this code
      </p>
      <p className="type-numeric-xl tnum" aria-label={spokenCode}>
        {spacedCode}
      </p>
      <div className={styles.shareButtons}>
        <Button variant="primary" onClick={handleCopy}>
          {copied ? "Link copied" : "Copy link"}
        </Button>
        {canShare && (
          <Button variant="secondary" onClick={handleNativeShare}>
            <Share2 size={16} strokeWidth={1.5} aria-hidden="true" />
            Share
          </Button>
        )}
      </div>
      <p className="type-small" style={{ color: "var(--text-2)" }}>
        Expires at {formatEpochClockTime(expiresAtMs)}
      </p>
    </section>
  );
}

export function RiderList({ session }: { session: SyncSession }) {
  const selfRider = session.riders[0];
  const friendRider = session.riders[1];

  return (
    <div className={styles.riderList} role="list" aria-label="Riders">
      {selfRider && (
        <div className={styles.riderRow} role="listitem">
          <div className={styles.riderLeft}>
            <SignalGlyph tone="fine" size={9} />
            <span className="type-body-strong">{selfRider.label || "You"}</span>
            <span className="type-small" style={{ color: "var(--text-2)" }}>
              {getStationName(selfRider.origin)}
            </span>
          </div>
          <span className="type-small" style={{ color: "var(--text-2)" }}>
            Joined
          </span>
        </div>
      )}

      {friendRider ? (
        <div className={styles.riderRow} role="listitem">
          <div className={styles.riderLeft}>
            <SignalGlyph tone="fine" size={9} />
            <span className="type-body-strong">{friendRider.label || "Your friend"}</span>
            <span className="type-small" style={{ color: "var(--text-2)" }}>
              {getStationName(friendRider.origin)}
            </span>
          </div>
          <span className="type-small" style={{ color: "var(--text-2)" }}>
            Joined
          </span>
        </div>
      ) : (
        <div className={styles.riderRow} role="listitem">
          <div className={styles.riderLeft}>
            <SignalGlyph tone="muted" size={9} />
            <span className="type-body" style={{ color: "var(--text-2)" }}>
              Your friend
            </span>
          </div>
          <span className="type-small" style={{ color: "var(--text-3)" }}>
            Waiting
          </span>
        </div>
      )}
    </div>
  );
}
