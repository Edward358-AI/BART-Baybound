"use client";

import { HOME_COPY, type HomePromiseTab } from "@tidebound/bart-ui";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useMemo, useState } from "react";

import { DepartureBoard } from "@/components/transit/DepartureBoard";
import { LineStatusStrip } from "@/components/transit/LineStatusStrip";
import { MergeDiagram } from "@/components/transit/MergeDiagram";
import { NetworkGraphic } from "@/components/transit/NetworkGraphic";
import { StopAlarmCard } from "@/components/transit/StopAlarmCard";
import { ButtonLink } from "@/components/ui/Button";
import { LineTag } from "@/components/ui/LineTag";
import { ScrollReveal } from "@/components/ui/ScrollReveal";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { getStationName, mostConnectedStation } from "@/lib/bart-static";
import { EXAMPLE_STOP_ALARM_TRAIN, EXAMPLE_SYNC_ITINERARY } from "@/lib/home-examples";
import { useLiveTrains } from "@/lib/live-data";
import { useHydratedReducedMotion } from "@/lib/motion";
import { usePreferences } from "@/lib/preferences";

import styles from "./HomeView.module.css";

const FEATURE_TABS = HOME_COPY.promises.map((p) => ({
  value: p.id,
  label: p.tabLabel,
}));

export function HomeView() {
  const { savedStations, hydrated } = usePreferences();
  const { trains: liveTrains } = useLiveTrains(10_000);
  const reduced = useHydratedReducedMotion();
  const [activeTabId, setActiveTabId] = useState<HomePromiseTab["id"]>("arrivals");

  const featuredStationId = useMemo(
    () => (hydrated && savedStations[0] ? savedStations[0] : mostConnectedStation.id),
    [hydrated, savedStations],
  );

  const activePromise =
    HOME_COPY.promises.find((p) => p.id === activeTabId) ?? HOME_COPY.promises[0]!;

  const highlightedTrain = EXAMPLE_STOP_ALARM_TRAIN;

  return (
    <div className={styles.page}>
      {/* Hero */}
      <section className={styles.heroSection}>
        <div className={`container ${styles.heroGrid}`}>
          <div className={styles.heroCopy}>
            <h1 className={`type-display ${styles.heroReveal}`}>{HOME_COPY.headline}</h1>

            <p
              className={`type-body ${styles.subcopy} ${styles.heroReveal} ${styles.heroRevealDelay1}`}
            >
              <span style={{ color: "var(--text-1)" }}>{HOME_COPY.lead}</span> {HOME_COPY.subcopy}
            </p>

            <div
              className={`${styles.heroButtons} ${styles.heroReveal} ${styles.heroRevealDelay2}`}
            >
              <ButtonLink href={HOME_COPY.primaryAction.href} variant="primary" mobileLarge>
                {HOME_COPY.primaryAction.label}
              </ButtonLink>
              <ButtonLink href={HOME_COPY.secondaryAction.href} variant="secondary" mobileLarge>
                {HOME_COPY.secondaryAction.label}
              </ButtonLink>
            </div>
          </div>

          <div className={styles.heroVisual}>
            <NetworkGraphic trains={liveTrains} animateIntro className={styles.heroNetwork} />
          </div>
        </div>
      </section>

      {/* Hairline-ruled line status strip */}
      <LineStatusStrip />

      {/* Saved stations strip (only when saved) */}
      {hydrated && savedStations.length > 0 && (
        <ScrollReveal>
          <section className={`container ${styles.savedSection}`} aria-label="Your stations">
            <div className={styles.sectionHeader}>
              <h2 className="type-title">Your stations</h2>
              <Link href="/departures" className="type-small-strong hairline-link">
                See departures
              </Link>
            </div>

            <div className={styles.savedBoardsGrid}>
              {savedStations.slice(0, 3).map((stationId) => (
                <div key={stationId} className={styles.savedBoardCol}>
                  <div className={styles.savedBoardHeader}>
                    <Link href={`/stations/${stationId}`} className="type-subheading">
                      {getStationName(stationId)}
                    </Link>
                  </div>
                  <DepartureBoard stationId={stationId} compact />
                </div>
              ))}
            </div>
          </section>
        </ScrollReveal>
      )}

      {/* Four promises feature tabs */}
      <ScrollReveal>
        <section className={`container ${styles.featuresSection}`} aria-label="Capabilities">
          <div className={styles.tabsRow}>
            <SegmentedControl
              ariaLabel="Tidebound features"
              options={FEATURE_TABS}
              value={activeTabId}
              onChange={(val) => setActiveTabId(val as HomePromiseTab["id"])}
              className={styles.featureTabs}
            />
          </div>

          <div className={styles.featurePanel}>
            <AnimatePresence initial={false} mode="wait">
              <motion.div
                key={activePromise.id}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reduced ? 0.1 : 0.2 }}
                className={styles.featurePanelInner}
              >
                <div className={styles.featureTextCol}>
                  <div className={styles.featureHeadingRow}>
                    <h2 className="type-title">{activePromise.title}</h2>
                    {activePromise.isExample && (
                      <span className="type-small" style={{ color: "var(--text-3)" }}>
                        Example
                      </span>
                    )}
                  </div>

                  <ul className={styles.markerList}>
                    {activePromise.bullets.map((bullet) => (
                      <li key={bullet} className={styles.markerItem}>
                        <span className={styles.listDot} aria-hidden="true" />
                        <span className="type-body" style={{ color: "var(--text-2)" }}>
                          {bullet}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <div className={styles.featureAction}>
                    <ButtonLink href={activePromise.href} variant="secondary">
                      {activePromise.linkLabel}
                    </ButtonLink>
                  </div>
                </div>

                <div className={styles.featureDemoCol}>
                  {activePromise.id === "arrivals" && (
                    <div className={styles.demoCardFrame}>
                      <div className={styles.demoStationTitle}>
                        <Link href={`/stations/${featuredStationId}`} className="type-subheading">
                          {getStationName(featuredStationId)}
                        </Link>
                      </div>
                      <DepartureBoard stationId={featuredStationId} compact />
                    </div>
                  )}

                  {activePromise.id === "tracking" && (
                    <div className={styles.demoCardFrame}>
                      <NetworkGraphic
                        trains={[highlightedTrain]}
                        highlightedTripId={highlightedTrain.tripId}
                      />
                      <div className={styles.highlightedTrainCard}>
                        <LineTag lineId={highlightedTrain.lineId} variant="full" />
                        <span className="type-body-strong">Toward {highlightedTrain.headsign}</span>
                        <span className="type-small" style={{ color: "var(--text-2)" }}>
                          Between {getStationName(highlightedTrain.previousStationId)} and{" "}
                          {getStationName(highlightedTrain.nextStationId)},{" "}
                          {Math.max(1, Math.round(highlightedTrain.etaNextSec / 60))} min
                        </span>
                      </div>
                    </div>
                  )}

                  {activePromise.id === "alarms" && (
                    <StopAlarmCard
                      train={highlightedTrain}
                      initialStationId="WCRK"
                      previewDelayShiftSec={180}
                    />
                  )}

                  {activePromise.id === "sync" && (
                    <div className={styles.demoCardFrame}>
                      <MergeDiagram
                        itinerary={EXAMPLE_SYNC_ITINERARY}
                        riderNames={["You", "Maya"]}
                        showInstructions={false}
                      />
                    </div>
                  )}
                </div>
              </motion.div>
            </AnimatePresence>
          </div>
        </section>
      </ScrollReveal>
    </div>
  );
}
