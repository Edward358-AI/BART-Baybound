"use client";

import "maplibre-gl/dist/maplibre-gl.css";

import { OSM_ATTRIBUTION } from "@baybound/bart-ui";
import { Minus, Plus } from "lucide-react";
import type { Map as MapLibreMap } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";

import { IconButton } from "@/components/ui/Button";
import { MAP_BOUNDS } from "@/generated/map-geo";
import { buildMapStyle, MAP_TILE_BOUNDS, parseTrainIconId, TRAIN_LAYER_IDS } from "@/lib/map-style";
import { usePreferences } from "@/lib/preferences";
import { TRAIN_ARROW_PATH, TRAIN_ARROW_RING } from "@/lib/train-arrow";
import type { TrackedTrain } from "@/lib/types";

import styles from "./MapCanvas.module.css";

export interface MapCanvasProps {
  trains: readonly TrackedTrain[];
  activeLineIds: readonly string[];
  selectedTripId: string | null;
  followedTripId: string | null;
  /** A click on a train gives its trip id; a click anywhere else on the map gives null. */
  onMapClick: (tripId: string | null) => void;
}

let pmtilesRegistered = false;

/** The mobile sheet's default height as a share of the map (`.sheetHalf` in MapView.module.css). */
export const SHEET_HALF = 0.4;

/** Keeps the camera's focus clear of the 360px desktop panel and the mobile sheet. */
function panelPadding(container: HTMLElement) {
  return window.matchMedia("(min-width: 768px)").matches
    ? { top: 40, right: 40, bottom: 40, left: 400 }
    : {
        top: 24,
        right: 24,
        bottom: Math.round(container.clientHeight * SHEET_HALF) + 16,
        left: 24,
      };
}

/** Draws one train arrow in a line color with its ring, at the screen's pixel density. */
function drawTrainArrow(fill: string, ring: string) {
  const box = 22;
  const ratio = Math.ceil(window.devicePixelRatio || 1);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = box * ratio;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.translate(box / 2, box / 2);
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

/**
 * The live map (DESIGN.md §11.5): our self-hosted OpenStreetMap basemap read from one PMTiles
 * file, with BART lines, stations, and trains drawn on top. If the tile file is missing, the
 * basemap stays blank and the lines still draw.
 */
export function MapCanvas({
  trains,
  activeLineIds,
  selectedTripId,
  followedTripId,
  onMapClick,
}: MapCanvasProps) {
  const { resolvedTheme } = usePreferences();
  const containerRef = useRef<HTMLDivElement>(null);
  const onClickRef = useRef(onMapClick);
  const [map, setMap] = useState<MapLibreMap | null>(null);

  useEffect(() => {
    onClickRef.current = onMapClick;
  }, [onMapClick]);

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
          fitBoundsOptions: { padding: panelPadding(container) },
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
          const fit = m.cameraForBounds(MAP_BOUNDS, { padding: panelPadding(container) });
          if (fit?.zoom !== undefined) m.setMinZoom(fit.zoom);
        };
        fitNetworkMinZoom();
        m.on("resize", fitNetworkMinZoom);

        // Train arrows are drawn here the first time the style asks for a color pair.
        // (The styleimagemissing event fires too late for some tiles, which then lose their arrows.)
        m.setMissingStyleImageResolver((id) => {
          const colors = parseTrainIconId(id);
          if (!colors || m.hasImage(id)) return;
          const arrow = drawTrainArrow(colors.fill, colors.ring);
          if (arrow) m.addImage(id, arrow.image, { pixelRatio: arrow.pixelRatio });
        });

        // MapLibre only fires click when the pointer barely moved, so a drag never counts.
        m.on("click", (e) => {
          const [hit] = m.queryRenderedFeatures(e.point, { layers: TRAIN_LAYER_IDS });
          const tripId: unknown = hit?.properties?.tripId;
          onClickRef.current(typeof tripId === "string" ? tripId : null);
        });
        m.on("mouseenter", TRAIN_LAYER_IDS, () => {
          m.getCanvas().style.cursor = "pointer";
        });
        m.on("mouseleave", TRAIN_LAYER_IDS, () => {
          m.getCanvas().style.cursor = "";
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

  // MapLibre diffs the new style against the old one, so this only touches what changed.
  useEffect(() => {
    map?.setStyle(
      buildMapStyle(resolvedTheme, window.location.origin, {
        trains,
        activeLineIds,
        selectedTripId,
      }),
    );
  }, [map, resolvedTheme, trains, activeLineIds, selectedTripId]);

  // Follow the train. MapLibre skips the animation when the rider prefers reduced motion.
  useEffect(() => {
    if (!map || !followedTripId) return;
    const train = trains.find((t) => t.tripId === followedTripId);
    if (!train) return;
    map.easeTo({
      center: [train.lng, train.lat],
      zoom: Math.max(map.getZoom(), 13),
      padding: panelPadding(map.getContainer()),
    });
  }, [map, followedTripId, trains]);

  return (
    <div className={styles.canvasWrap}>
      <div
        ref={containerRef}
        className={styles.map}
        role="region"
        aria-label="Bay Area BART train map"
      />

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
