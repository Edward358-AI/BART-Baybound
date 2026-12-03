import {
  getBasemapPalette,
  getThemeTokens,
  OSM_ATTRIBUTION,
  type ResolvedTheme,
} from "@baybound/bart-ui";
import { layers, namedFlavor, type Flavor } from "@protomaps/basemaps";
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";

import { MAP_LINES, MAP_STATIONS } from "../generated/map-geo";
import { lineById } from "./bart-static";
import type { TrackedTrain } from "./types";

// The tile file lives on Cloudflare R2 in production (NEXT_PUBLIC_MAP_TILES_URL, see
// apps/web/README.md); in dev it's served from the gitignored public/map folder.
export const MAP_TILES_PATH = process.env.NEXT_PUBLIC_MAP_TILES_URL || "/map/bay-area.pmtiles";

/** The extract's box ([[west, south], [east, north]], see apps/web/README.md). The map can't pan past it. */
export const MAP_TILE_BOUNDS: [[number, number], [number, number]] = [
  [-123.03, 37.1],
  [-121.25, 38.32],
];

const FONT = "Manrope Medium";
const FONT_BOLD = "Manrope SemiBold";

/** Basemap layers riders need (DESIGN.md §11.5): land, water, roads, street and place labels. */
const BASEMAP_LAYER_IDS =
  /^(background|earth|water|water_river|water_stream|landuse_pier|roads_pier|roads_(tunnels_|bridges_)?(other|link|minor_service|minor|major|highway)|roads_labels_(minor|major)|places_(subplace|locality)|water_label_(ocean|lakes)|water_waterway_label|earth_label_islands)$/;

function basemapFlavor(theme: ResolvedTheme): Flavor {
  const p = getBasemapPalette(theme);
  return {
    ...namedFlavor(theme === "light" ? "white" : "black"),
    background: p.land,
    earth: p.land,
    pier: p.land,
    water: p.water,
    other: p.minorRoads,
    minor_service: p.minorRoads,
    minor_a: p.minorRoads,
    minor_b: p.minorRoads,
    link: p.majorRoads,
    major: p.majorRoads,
    highway: p.highways,
    tunnel_other: p.minorRoads,
    tunnel_minor: p.minorRoads,
    tunnel_link: p.majorRoads,
    tunnel_major: p.majorRoads,
    tunnel_highway: p.highways,
    bridges_other: p.minorRoads,
    bridges_minor: p.minorRoads,
    bridges_link: p.majorRoads,
    bridges_major: p.majorRoads,
    bridges_highway: p.highways,
    roads_label_minor: p.labels,
    roads_label_minor_halo: p.land,
    roads_label_major: p.labels,
    roads_label_major_halo: p.land,
    ocean_label: p.labels,
    subplace_label: p.labels,
    subplace_label_halo: p.land,
    city_label: p.labels,
    city_label_halo: p.land,
    regular: FONT,
    bold: FONT_BOLD,
    italic: FONT,
  };
}

function basemapLayers(theme: ResolvedTheme): LayerSpecification[] {
  return (layers("protomaps", basemapFlavor(theme), { lang: "en" }) as LayerSpecification[])
    .filter((layer) => BASEMAP_LAYER_IDS.test(layer.id))
    .map((layer) => {
      if (layer.type !== "symbol") return layer;
      const layout = { ...layer.layout };
      // We ship no sprite sheet, so drop the town-dot icons and keep the labels.
      delete layout["icon-image"];
      delete layout["icon-size"];
      // No all-caps or tracked-out labels (DESIGN.md §14).
      delete layout["text-transform"];
      delete layout["text-letter-spacing"];
      // Town names stay smaller than station names, which are what riders look for.
      if (layer.id === "places_locality") {
        layout["text-size"] = ["interpolate", ["linear"], ["zoom"], 8, 11, 12, 13, 15, 14];
      }
      return { ...layer, layout };
    });
}

export interface MapOverlayState {
  trains: readonly TrackedTrain[];
  activeLineIds: readonly string[];
  selectedTripId: string | null;
}

/**
 * The whole map style for one theme and overlay state. MapLibre diffs successive styles, so the
 * canvas rebuilds this on every change instead of patching layers by hand.
 */
export function buildMapStyle(
  theme: ResolvedTheme,
  origin: string,
  { trains, activeLineIds, selectedTripId }: MapOverlayState,
): StyleSpecification {
  const t = getThemeTokens(theme);
  const filtering = activeLineIds.length > 0;
  const lineOpacity: ExpressionSpecification | number = filtering
    ? ["case", ["in", ["get", "id"], ["literal", [...activeLineIds]]], 1, 0.18]
    : 1;
  // DESIGN.md §11.5: 2px route strokes below zoom 11, 3px above.
  const lineWidth: ExpressionSpecification = ["step", ["zoom"], 2, 11, 3];

  const trainFeatures = trains
    .filter((train) => !filtering || activeLineIds.includes(train.lineId))
    .map((train) => ({
      type: "Feature" as const,
      properties: {
        tripId: train.tripId,
        bearing: train.bearingDeg,
        icon: trainIconId(lineById.get(train.lineId)?.color ?? t.text1, t.lineCasing ?? t.bg),
      },
      geometry: { type: "Point" as const, coordinates: [train.lng, train.lat] },
    }));

  const overlay: LayerSpecification[] = [
    ...(t.lineCasing
      ? [
          {
            id: "bart-lines-casing",
            type: "line",
            source: "bart-lines",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": t.lineCasing,
              "line-width": ["step", ["zoom"], 4, 11, 5],
              "line-opacity": lineOpacity,
            },
          } satisfies LayerSpecification,
        ]
      : []),
    {
      id: "bart-lines",
      type: "line",
      source: "bart-lines",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": lineWidth,
        "line-opacity": lineOpacity,
      },
    },
    {
      id: "bart-stations",
      type: "circle",
      source: "bart-stations",
      paint: {
        "circle-radius": ["case", ["get", "isTransfer"], 4.8, 3.2],
        "circle-color": t.bg,
        "circle-stroke-color": t.text1,
        "circle-stroke-width": 1.6,
      },
    },
    {
      // Transfer stations are always labeled; the rest from zoom 11 (DESIGN.md §11.5).
      id: "bart-station-labels",
      type: "symbol",
      source: "bart-stations",
      layout: {
        "text-field": [
          "step",
          ["zoom"],
          ["case", ["get", "isTransfer"], ["get", "label"], ""],
          11,
          ["get", "label"],
        ],
        "text-font": [FONT_BOLD],
        "text-size": 13,
        "text-variable-anchor": ["left", "right", "top", "bottom"],
        "text-radial-offset": 0.8,
      },
      paint: { "text-color": t.text1, "text-halo-color": t.bg, "text-halo-width": 2 },
    },
    {
      // An invisible, finger-sized target around each train.
      id: "bart-train-hit",
      type: "circle",
      source: "bart-trains",
      paint: { "circle-radius": 16, "circle-opacity": 0 },
    },
    {
      id: "bart-train-selected",
      type: "circle",
      source: "bart-trains",
      filter: ["==", ["get", "tripId"], selectedTripId ?? ""],
      paint: {
        "circle-radius": 13,
        "circle-color": "rgba(0, 0, 0, 0)",
        "circle-stroke-color": t.text1,
        "circle-stroke-width": 2,
      },
    },
    {
      // An arrow pointing the way the train is heading (DESIGN.md §7), drawn by the canvas.
      id: "bart-trains",
      type: "symbol",
      source: "bart-trains",
      layout: {
        "icon-image": ["get", "icon"],
        "icon-rotate": ["get", "bearing"],
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    },
  ];

  return {
    version: 8,
    "font-faces": {
      [FONT]: `${origin}/map/fonts/Manrope-Medium.ttf`,
      [FONT_BOLD]: `${origin}/map/fonts/Manrope-SemiBold.ttf`,
    },
    sources: {
      protomaps: {
        type: "vector",
        url: `pmtiles://${new URL(MAP_TILES_PATH, origin).href}`,
        attribution: OSM_ATTRIBUTION,
      },
      "bart-lines": { type: "geojson", data: MAP_LINES },
      "bart-stations": { type: "geojson", data: MAP_STATIONS },
      "bart-trains": {
        type: "geojson",
        data: { type: "FeatureCollection", features: trainFeatures },
      },
    },
    layers: [...basemapLayers(theme), ...overlay],
  };
}

/** Image id for a train arrow; the canvas draws it on demand from the two colors in the id. */
export function trainIconId(fill: string, ring: string): string {
  return `train:${fill}:${ring}`;
}

/** Inverse of `trainIconId`, or null for any other image id. */
export function parseTrainIconId(id: string): { fill: string; ring: string } | null {
  const [kind, fill, ring] = id.split(":");
  return kind === "train" && fill && ring ? { fill, ring } : null;
}

/** Layers a click or tap can select a train from. */
export const TRAIN_LAYER_IDS = ["bart-train-hit"];
