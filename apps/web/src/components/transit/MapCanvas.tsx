"use client";

import "maplibre-gl/dist/maplibre-gl.css";

import { OSM_ATTRIBUTION } from "@tidebound/bart-ui";
import { Minus, Plus } from "lucide-react";
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { IconButton } from "@/components/ui/Button";
import { LineTag } from "@/components/ui/LineTag";
import { MAP_BOUNDS } from "@/generated/map-geo";
import { getStationName } from "@/lib/bart-static";
import {
  buildMapStyle,
  buildTrainsGeoJson,
  classifyTrainHitsAtPoint,
  MAP_TILE_BOUNDS,
  parseTrainIconId,
  resolveMapTap,
  visibleTrains,
} from "@/lib/map-style";
import { useHydratedReducedMotion } from "@/lib/motion";
import { usePreferences } from "@/lib/preferences";
import { TRAIN_ARROW_PATH, TRAIN_ARROW_RING } from "@/lib/train-arrow";
import type { TrackedTrain } from "@/lib/types";

import styles from "./MapCanvas.module.css";

export interface MapCanvasProps {
  trains: readonly TrackedTrain[];
  activeLineIds: readonly string[];
  selectedTripId: string | null;
  selectedStationId?: string | null;
  followedTripId: string | null;
  /** Width of the desktop side panel (0 when collapsed) so camera padding adapts cleanly. */
  desktopPanelWidth?: number;
  /** A click on a train gives its trip id; a click anywhere else on the map gives null. */
  onMapClick: (tripId: string | null) => void;
  /** Called when clicking a station circle or label on the map. */
  onStationClick?: (stationId: string) => void;
}

let pmtilesRegistered = false;

/** The mobile sheet's default peek height + buffer, keeping ~85% open map above it. */
export const SHEET_HALF = 0.4;
const MOBILE_PEEK_PADDING_PX = 88;
const DEFAULT_DESKTOP_PANEL_WIDTH_PX = 340;

/** Keeps the camera's focus clear of the desktop panel (if open) and the mobile peek sheet. */
function panelPadding(desktopPanelWidth = DEFAULT_DESKTOP_PANEL_WIDTH_PX, containerWidth?: number) {
  if (!window.matchMedia("(min-width: 768px)").matches) {
    return {
      top: 20,
      right: 20,
      bottom: MOBILE_PEEK_PADDING_PX,
      left: 20,
    };
  }
  const desiredLeft =
    desktopPanelWidth > 0
      ? Math.min(
          desktopPanelWidth + 32,
          containerWidth ? Math.floor(containerWidth * 0.48) : desktopPanelWidth + 32,
        )
      : 40;
  return { top: 40, right: 40, bottom: 40, left: desiredLeft };
}

interface Chooser {
  trains: TrackedTrain[];
  placement: CSSProperties;
}

/** `.chooser`'s width in MapCanvas.module.css. */
const CHOOSER_WIDTH = 248;

/**
 * Puts the list just above the tap, where a finger doesn't cover it, or below it near the top
 * edge. It stays clear of the desktop panel and inside the map.
 */
function chooserPlacement(
  { x, y }: { x: number; y: number },
  count: number,
  container: HTMLElement,
): CSSProperties {
  const pad = panelPadding(DEFAULT_DESKTOP_PANEL_WIDTH_PX, container.clientWidth);
  const left = Math.min(
    Math.max(8, pad.left - 24, x - CHOOSER_WIDTH / 2),
    container.clientWidth - CHOOSER_WIDTH - 8,
  );
  const estimatedHeight = 44 + 52 * count;
  return y - 16 - estimatedHeight >= 8
    ? { left, top: y - 16, transform: "translateY(-100%)" }
    : { left, top: y + 16 };
}

/**
 * Draws one train arrow in a line color with its ring, at the screen's pixel density. A
 * selected train also gets its 13px selection ring around the arrow.
 */
function drawTrainArrow(fill: string, ring: string, selectRing: string | null) {
  const box = selectRing ? 32 : 22;
  const ratio = Math.ceil(window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = box * ratio;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.translate(box / 2, box / 2);
  if (selectRing) {
    ctx.beginPath();
    ctx.arc(0, 0, 13, 0, Math.PI * 2);
    ctx.lineWidth = 2;
    ctx.strokeStyle = selectRing;
    ctx.stroke();
  }
  const arrow = new Path2D(TRAIN_ARROW_PATH);
  // Stroke first at double width, so the fill covers its inner half and only the ring shows.
  ctx.lineJoin = "round";
  ctx.lineWidth = TRAIN_ARROW_RING * 2;
  ctx.strokeStyle = ring;
  ctx.stroke(arrow);
  ctx.fillStyle = fill;
  ctx.fill(arrow);
  return { image: ctx.getImageData(0, 0, canvas.width, canvas.height), pixelRatio: ratio };
}

/** The basemap's required credit. Phones show it on the sheet (MapView), so it moves with it. */
export function MapAttribution({ className }: { className?: string }) {
  return (
    <a
      href="https://www.openstreetmap.org/copyright"
      target="_blank"
      rel="noreferrer"
      className={`type-micro ${className ?? ""}`}
      style={{ color: "var(--text-3)" }}
    >
      {OSM_ATTRIBUTION}
    </a>
  );
}

const TWEEN_DURATION_MS = 10_000;
const SNAP_DISTANCE_METERS = 2_000;

function approxDistanceMeters(latA: number, lngA: number, latB: number, lngB: number): number {
  const dLat = (latB - latA) * 111_320;
  const dLng = (lngB - lngA) * 111_320 * Math.cos(((latA + latB) * Math.PI) / 360);
  return Math.hypot(dLat, dLng);
}

function interpolateBearing(prevDeg: number, nextDeg: number, alpha: number): number {
  const delta = ((((nextDeg - prevDeg) % 360) + 540) % 360) - 180;
  return (prevDeg + delta * alpha + 360) % 360;
}

/**
 * The live map (DESIGN.md §11.5): our self-hosted OpenStreetMap basemap read from one PMTiles
 * file, with BART lines, stations, and trains drawn on top. If the tile file is missing, the
 * basemap stays blank and the lines still draw.
 */
export function MapCanvas({
  trains,
  activeLineIds,
  selectedTripId,
  selectedStationId = null,
  followedTripId,
  desktopPanelWidth = DEFAULT_DESKTOP_PANEL_WIDTH_PX,
  onMapClick,
  onStationClick,
}: MapCanvasProps) {
  const { resolvedTheme } = usePreferences();
  const reduced = useHydratedReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);
  const onClickRef = useRef(onMapClick);
  const onStationClickRef = useRef(onStationClick);
  const desktopPanelWidthRef = useRef(desktopPanelWidth);
  desktopPanelWidthRef.current = desktopPanelWidth;
  const prevCollapsedRef = useRef(desktopPanelWidth === 0);
  const [map, setMap] = useState<MapLibreMap | null>(null);
  // Several trains under one tap: the rider picks one from a short list at the tap.
  const [chooser, setChooser] = useState<Chooser | null>(null);
  const chooserRef = useRef<Chooser | null>(null);
  const chooserEl = useRef<HTMLDivElement>(null);
  const renderedTrainsRef = useRef<readonly TrackedTrain[]>(trains);
  const overlayRef = useRef({
    resolvedTheme,
    activeLineIds,
    selectedTripId,
    selectedStationId,
    followedTripId,
  });
  overlayRef.current = {
    resolvedTheme,
    activeLineIds,
    selectedTripId,
    selectedStationId,
    followedTripId,
  };
  // The trains drawn right now (tweened, filtered), which is what a tap is tested against.
  const shownRef = useRef<readonly TrackedTrain[]>([]);

  useEffect(() => {
    onClickRef.current = onMapClick;
    onStationClickRef.current = onStationClick;
    chooserRef.current = chooser;
  }, [onMapClick, onStationClick, chooser]);

  useEffect(() => {
    chooserEl.current?.querySelector("button")?.focus();
  }, [chooser]);

  // Create the map once, client-side only; the next effect gives it its style.
  useEffect(() => {
    let disposed = false;
    let instance: MapLibreMap | null = null;

    void Promise.all([import("maplibre-gl"), import("pmtiles")]).then(
      ([maplibregl, { Protocol }]) => {
        const container = containerRef.current;
        if (disposed || !container) return;
        if (!pmtilesRegistered) {
          // Copied there by scripts/copy-map-worker.mjs on dev and build.
          maplibregl.setWorkerUrl(`${window.location.origin}/map/maplibre-gl-worker.mjs`);
          maplibregl.addProtocol("pmtiles", new Protocol().tile);
          pmtilesRegistered = true;
        }

        const m = new maplibregl.Map({
          container,
          style: { version: 8, sources: {}, layers: [] },
          bounds: MAP_BOUNDS,
          fitBoundsOptions: {
            padding: panelPadding(desktopPanelWidthRef.current, container.clientWidth),
          },
          // Never pan or zoom out past the street data, so no empty strip shows.
          maxBounds: MAP_TILE_BOUNDS,
          minZoom: 8,
          maxZoom: 18,
          attributionControl: false,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
        m.touchZoomRotate.disableRotation();
        m.keyboard.disableRotation();

        // The furthest a rider can zoom out is the whole network; the streets around it are margin.
        const fitNetworkMinZoom = () => {
          const fit = m.cameraForBounds(MAP_BOUNDS, {
            padding: panelPadding(desktopPanelWidthRef.current, container.clientWidth),
          });
          if (fit?.zoom !== undefined) m.setMinZoom(fit.zoom);
        };
        fitNetworkMinZoom();
        m.on("resize", fitNetworkMinZoom);

        // Train arrows are drawn here the first time the style asks for a color pair.
        // (The styleimagemissing event fires too late for some tiles, which then lose their arrows.)
        m.setMissingStyleImageResolver((id) => {
          const colors = parseTrainIconId(id);
          if (!colors || m.hasImage(id)) return;
          const arrow = drawTrainArrow(colors.fill, colors.ring, colors.selectRing);
          if (arrow) m.addImage(id, arrow.image, { pixelRatio: arrow.pixelRatio });
        });

        const trainHitsAt = (point: { x: number; y: number }) =>
          classifyTrainHitsAtPoint(
            shownRef.current,
            (t) => m.project([t.lng, t.lat]),
            m.getZoom(),
            point,
          );

        const stationHitAt = (point: { x: number; y: number }) => {
          const queryLayerId = (layerId: string, radiusPx: number): string | null => {
            if (!m.getLayer(layerId)) return null;
            const features = m.queryRenderedFeatures(
              [
                [point.x - radiusPx, point.y - radiusPx],
                [point.x + radiusPx, point.y + radiusPx],
              ],
              { layers: [layerId] },
            );
            const rawId = features[0]?.properties?.id;
            return typeof rawId === "string" && rawId.length > 0 ? rawId : null;
          };
          return {
            labelStationId: queryLayerId("bart-station-labels", 4),
            circleStationId: queryLayerId("bart-stations", 10),
          };
        };

        // MapLibre only fires click when the pointer barely moved, so a drag never counts.
        m.on("click", (e) => {
          const { direct, reach } = trainHitsAt(e.point);
          const { labelStationId, circleStationId } = stationHitAt(e.point);
          const tap = resolveMapTap({
            directTrainHits: direct,
            reachTrainHits: reach,
            labelStationId,
            circleStationId,
          });
          const wasChoosing = chooserRef.current !== null;

          if (tap.kind === "trains") {
            const hits = tap.trains;
            const next =
              hits.length > 1
                ? { trains: hits, placement: chooserPlacement(e.point, hits.length, container) }
                : null;
            chooserRef.current = next;
            setChooser(next);
            if (next) return;
            onClickRef.current(hits[0]!.tripId);
            return;
          }

          chooserRef.current = null;
          setChooser(null);

          if (tap.kind === "station") {
            onStationClickRef.current?.(tap.stationId);
            return;
          }

          // A click on empty map while the chooser list was open only closes the list.
          if (wasChoosing) return;
          onClickRef.current(null);
        });
        m.on("mousemove", (e) => {
          const { reach } = trainHitsAt(e.point);
          const { labelStationId, circleStationId } = stationHitAt(e.point);
          const hit = reach.length > 0 || labelStationId !== null || circleStationId !== null;
          m.getCanvas().style.cursor = hit ? "pointer" : "";
        });
        // The list points at where the trains were; once the map moves, it's stale.
        m.on("movestart", () => {
          chooserRef.current = null;
          setChooser(null);
        });

        instance = m;
        setMap(m);
      },
    );

    return () => {
      disposed = true;
      instance?.remove();
    };
  }, []);

  // MapLibre diffs the new style against the old one; train coordinates stream via GeoJSON setData.
  useEffect(() => {
    // A new line filter changes what's drawn before the next train update arrives.
    shownRef.current = visibleTrains(renderedTrainsRef.current, activeLineIds);
    map?.setStyle(
      buildMapStyle(resolvedTheme, window.location.origin, {
        trains: renderedTrainsRef.current,
        activeLineIds,
        selectedTripId,
        selectedStationId,
        followedTripId,
      }),
    );
  }, [map, resolvedTheme, activeLineIds, selectedTripId, selectedStationId, followedTripId]);

  // Smoothly tween train markers linearly over 10s between polls/pushes.
  useEffect(() => {
    const applyPositions = (list: readonly TrackedTrain[]) => {
      renderedTrainsRef.current = list;
      const overlay = overlayRef.current;
      shownRef.current = visibleTrains(list, overlay.activeLineIds);
      const source = map?.getSource("bart-trains") as GeoJSONSource | undefined;
      source?.setData(
        buildTrainsGeoJson(overlay.resolvedTheme, {
          trains: list,
          activeLineIds: overlay.activeLineIds,
          selectedTripId: overlay.selectedTripId,
          followedTripId: overlay.followedTripId,
        }),
      );
    };

    if (!map || reduced || document.hidden || renderedTrainsRef.current.length === 0) {
      applyPositions(trains);
      return;
    }

    const startMap = new Map(renderedTrainsRef.current.map((t) => [t.tripId, t]));
    const hasMovablePair = trains.some((next) => {
      const prev = startMap.get(next.tripId);
      if (!prev) return false;
      const moved = prev.lat !== next.lat || prev.lng !== next.lng;
      return (
        moved &&
        approxDistanceMeters(prev.lat, prev.lng, next.lat, next.lng) <= SNAP_DISTANCE_METERS
      );
    });

    if (!hasMovablePair) {
      applyPositions(trains);
      return;
    }

    const startTime = performance.now();
    let rafId = 0;

    const step = (now: number) => {
      if (document.hidden) {
        applyPositions(trains);
        return;
      }
      const alpha = Math.min(1, (now - startTime) / TWEEN_DURATION_MS);
      const interpolated = trains.map((next) => {
        const prev = startMap.get(next.tripId);
        if (
          !prev ||
          approxDistanceMeters(prev.lat, prev.lng, next.lat, next.lng) > SNAP_DISTANCE_METERS
        ) {
          return next;
        }
        return {
          ...next,
          lat: prev.lat + (next.lat - prev.lat) * alpha,
          lng: prev.lng + (next.lng - prev.lng) * alpha,
          bearingDeg: interpolateBearing(prev.bearingDeg, next.bearingDeg, alpha),
        };
      });

      applyPositions(interpolated);
      if (alpha < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [map, trains, reduced]);

  // Recompute minimum zoom on panel resize/collapse and re-center overview when toggling collapsed.
  useEffect(() => {
    if (!map) return;
    const isCollapsed = desktopPanelWidth === 0;
    const collapsedToggled = prevCollapsedRef.current !== isCollapsed;
    prevCollapsedRef.current = isCollapsed;

    const padding = panelPadding(desktopPanelWidth, containerRef.current?.clientWidth);
    const fit = map.cameraForBounds(MAP_BOUNDS, { padding });
    if (fit?.zoom !== undefined) {
      map.setMinZoom(fit.zoom);
    }

    if (
      collapsedToggled &&
      !followedTripId &&
      window.matchMedia("(min-width: 768px)").matches &&
      map.getZoom() <= map.getMinZoom() + 0.6
    ) {
      map.fitBounds(MAP_BOUNDS, {
        padding,
        duration: reduced ? 0 : 220,
      });
    }
  }, [map, desktopPanelWidth, followedTripId, reduced]);

  // Follow the train. MapLibre skips the animation when the rider prefers reduced motion.
  useEffect(() => {
    if (!map || !followedTripId) return;
    const train = trains.find((t) => t.tripId === followedTripId);
    if (!train) return;
    map.easeTo({
      center: [train.lng, train.lat],
      zoom: Math.max(map.getZoom(), 13),
      padding: panelPadding(desktopPanelWidthRef.current, containerRef.current?.clientWidth),
    });
  }, [map, followedTripId, trains]);

  const closeChooser = () => {
    chooserRef.current = null;
    setChooser(null);
  };

  const choose = (tripId: string) => {
    closeChooser();
    // Picking the train that's already selected keeps it (a plain click on it lets go).
    if (tripId !== selectedTripId) onMapClick(tripId);
  };

  return (
    <div className={styles.canvasWrap}>
      <div
        ref={containerRef}
        className={styles.map}
        role="region"
        aria-label="Bay Area BART train map"
      />

      {chooser && (
        <div
          ref={chooserEl}
          className={styles.chooser}
          style={chooser.placement}
          role="group"
          aria-label={`${chooser.trains.length} trains here`}
          onKeyDown={(e) => {
            if (e.key === "Escape") closeChooser();
          }}
        >
          <p className={`type-small ${styles.chooserTitle}`}>{chooser.trains.length} trains here</p>
          {chooser.trains.map((train) => (
            <button
              key={train.tripId}
              type="button"
              className={styles.chooserRow}
              onClick={() => choose(train.tripId)}
            >
              <LineTag lineId={train.lineId} variant="bar" />
              <span className={styles.chooserText}>
                <span className="type-small-strong">Toward {train.headsign}</span>
                <span className="type-small" style={{ color: "var(--text-2)" }}>
                  Next {getStationName(train.nextStationId)}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}

      <div className={styles.controls}>
        <div className={styles.zoomGroup}>
          <IconButton aria-label="Zoom in" onClick={() => map?.zoomIn()}>
            <Plus size={18} strokeWidth={1.5} />
          </IconButton>
          <IconButton aria-label="Zoom out" onClick={() => map?.zoomOut()}>
            <Minus size={18} strokeWidth={1.5} />
          </IconButton>
        </div>
        <MapAttribution className={styles.attribution} />
      </div>
    </div>
  );
}
