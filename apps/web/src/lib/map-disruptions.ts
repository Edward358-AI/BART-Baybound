import { DISRUPTION_THRESHOLDS, isPlausibleDelay, type Disruption } from "@tidebound/bart-math";

import { MAP_LINES, MAP_STATIONS, type MapLineFeature } from "../generated/map-geo";
import { getStationName, lineById } from "./bart-static";
import { getOrderedStationsForLine } from "./bart-timetable";
import { formatClockTime } from "./format";
import {
  getStitchedTracks,
  MAX_TRACK_SNAP_M,
  projectOntoTrack,
  sampleTrackAtDistance,
  type StitchedTrack,
} from "./track-snap";

// Map disruptions (docs/DISRUPTIONS.md §3 and §4.8): stretches are cut out of MAP_LINES, so
// they sit exactly on the line, with each piece's shared-track offset and direction kept.

type Coord = [number, number];

const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos((37.75 * Math.PI) / 180);
/** Pieces shorter than this are rounding where two features meet. */
const MIN_PIECE_M = 1;

function distM(a: Coord, b: Coord): number {
  return Math.hypot((a[0] - b[0]) * M_PER_DEG_LNG, (a[1] - b[1]) * M_PER_DEG_LAT);
}

const stationPoints = new Map(
  MAP_STATIONS.features.map((f) => [f.properties.id, f.geometry.coordinates]),
);
const stationLabels = new Map(
  MAP_STATIONS.features.map((f) => [f.properties.id, f.properties.label]),
);

/** One MAP_LINES feature placed on its line's stitched track. */
interface Piece {
  feature: MapLineFeature;
  /** Distance from the feature's first vertex at each vertex, in its own direction. */
  cum: number[];
  /** The span of the stitched track it covers. */
  lo: number;
  hi: number;
  /** Its first vertex is at `lo` (it runs the same way as the stitched track). */
  forward: boolean;
}

interface LineGeometry {
  track: StitchedTrack;
  pieces: Map<MapLineFeature, Piece>;
}

const geometryCache = new Map<string, LineGeometry | null>();

function lineGeometry(lineId: string): LineGeometry | null {
  const cached = geometryCache.get(lineId);
  if (cached !== undefined) return cached;
  const track = getStitchedTracks().get(lineId);
  let geo: LineGeometry | null = null;
  if (track) {
    const pieces = new Map<MapLineFeature, Piece>();
    for (const feature of MAP_LINES.features) {
      if (feature.properties.id !== lineId) continue;
      const coords = feature.geometry.coordinates;
      const cum = [0];
      for (let i = 1; i < coords.length; i++)
        cum.push(cum[i - 1]! + distM(coords[i - 1]!, coords[i]!));
      const start = projectOntoTrack(track, coords[0]![1], coords[0]![0]);
      const end = projectOntoTrack(track, coords.at(-1)![1], coords.at(-1)![0]);
      if (!start || !end) continue;
      const forward = end.alongM >= start.alongM;
      pieces.set(feature, {
        feature,
        cum,
        lo: Math.min(start.alongM, end.alongM),
        hi: Math.max(start.alongM, end.alongM),
        forward,
      });
    }
    geo = { track, pieces };
  }
  geometryCache.set(lineId, geo);
  return geo;
}

/** A spot on the stitched track as a distance along the piece's own coordinates. */
function ownDistance(piece: Piece, alongM: number): number {
  const len = piece.cum.at(-1)!;
  const span = piece.hi - piece.lo;
  const t = span > 0 ? (alongM - piece.lo) / span : 0;
  return Math.min(len, Math.max(0, (piece.forward ? t : 1 - t) * len));
}

/** The part of a polyline between two distances along it, `from` < `to`. */
function cut(coords: readonly Coord[], cum: readonly number[], from: number, to: number): Coord[] {
  const at = (d: number): Coord => {
    let i = 1;
    while (i < cum.length - 1 && cum[i]! < d) i++;
    const a = coords[i - 1]!;
    const b = coords[i]!;
    const span = cum[i]! - cum[i - 1]!;
    const t = span > 0 ? Math.min(1, Math.max(0, (d - cum[i - 1]!) / span)) : 0;
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  };
  const out: Coord[] = [at(from)];
  for (let i = 0; i < coords.length; i++) {
    if (cum[i]! > from && cum[i]! < to) out.push(coords[i]!);
  }
  out.push(at(to));
  return out;
}

/** Where a stretch between two stations lies on its line's stitched track. */
function stretchRange(lineId: string, fromStationId: string, toStationId: string) {
  const geo = lineGeometry(lineId);
  if (!geo) return null;
  const along = (stationId: string) => {
    const point = stationPoints.get(stationId);
    const proj = point && projectOntoTrack(geo.track, point[1], point[0]);
    return proj && proj.perpDistM <= MAX_TRACK_SNAP_M ? proj.alongM : null;
  };
  const a = along(fromStationId);
  const b = along(toStationId);
  if (a === null || b === null) return null;
  return { geo, lo: Math.min(a, b), hi: Math.max(a, b) };
}

/**
 * The line drawn between two of its stations: one piece per MAP_LINES feature the stretch
 * crosses, in that feature's direction and with its shared-track offset. Empty when either
 * station isn't on the line.
 */
export function sliceLineBetween(
  lineId: string,
  fromStationId: string,
  toStationId: string,
): Array<{ coordinates: Coord[]; offset: number }> {
  const range = stretchRange(lineId, fromStationId, toStationId);
  if (!range) return [];
  const out: Array<{ coordinates: Coord[]; offset: number }> = [];
  for (const piece of range.geo.pieces.values()) {
    const a = Math.max(range.lo, piece.lo);
    const b = Math.min(range.hi, piece.hi);
    if (b - a < MIN_PIECE_M) continue;
    const [from, to] = [ownDistance(piece, a), ownDistance(piece, b)].sort((x, y) => x - y);
    out.push({
      coordinates: cut(piece.feature.geometry.coordinates, piece.cum, from!, to!),
      offset: piece.feature.properties.offset,
    });
  }
  return out;
}

export type SplitLineFeature = MapLineFeature & {
  properties: MapLineFeature["properties"] & { closedBy?: string };
};

/**
 * MAP_LINES with closed stretches cut out into pieces marked `closedBy` (the disruption's id),
 * so the solid line can skip them and the dashed ghost can draw them. A background-colored mask
 * would show as a stripe over land and water; cutting leaves the basemap as it is.
 */
export function splitLinesForClosures(disruptions: readonly Disruption[]): {
  type: "FeatureCollection";
  features: SplitLineFeature[];
} {
  const byLine = new Map<string, Array<{ id: string; lo: number; hi: number }>>();
  for (const d of disruptions) {
    if (d.kind !== "no-service") continue;
    const range = stretchRange(d.lineId, d.stationIds[0] ?? "", d.stationIds.at(-1) ?? "");
    if (!range) continue;
    const list = byLine.get(d.lineId) ?? [];
    list.push({ id: d.id, lo: range.lo, hi: range.hi });
    byLine.set(d.lineId, list);
  }
  if (byLine.size === 0) return MAP_LINES;

  const features = MAP_LINES.features.flatMap((feature): SplitLineFeature[] => {
    const closures = byLine.get(feature.properties.id);
    const piece = closures && lineGeometry(feature.properties.id)?.pieces.get(feature);
    if (!closures || !piece) return [feature];
    const coords = feature.geometry.coordinates;
    const len = piece.cum.at(-1)!;
    const intervals = closures
      .map((c) => {
        const a = Math.max(c.lo, piece.lo);
        const b = Math.min(c.hi, piece.hi);
        if (b - a < MIN_PIECE_M) return null;
        const [from, to] = [ownDistance(piece, a), ownDistance(piece, b)].sort((x, y) => x - y);
        return { id: c.id, from: from!, to: to! };
      })
      .filter((x) => x !== null)
      .sort((x, y) => x.from - y.from);
    if (intervals.length === 0) return [feature];

    const out: SplitLineFeature[] = [];
    const push = (from: number, to: number, closedBy?: string) => {
      if (to - from < MIN_PIECE_M) return;
      out.push({
        type: "Feature",
        properties: { ...feature.properties, ...(closedBy ? { closedBy } : {}) },
        geometry: { type: "LineString", coordinates: cut(coords, piece.cum, from, to) },
      });
    };
    let cursor = 0;
    for (const { id, from, to } of intervals) {
      const start = Math.max(from, cursor);
      if (to <= start) continue;
      push(cursor, start);
      push(start, to, id);
      cursor = to;
    }
    push(cursor, len);
    return out;
  });
  return { type: "FeatureCollection", features };
}

export type CalloutCorner = "bottom-left" | "bottom-right" | "top-left" | "top-right";
export type DelayRingTier = 1 | 2 | 3;

export interface DisruptionFeatureProperties {
  disruptionId: string;
  kind: Disruption["kind"];
  /** The line's id, named like MAP_LINES so the same color and filter expressions work. */
  id: string;
  offset: number;
  label: string;
  anchor?: CalloutCorner;
}

const CHIP_ANCHOR_FRACTIONS = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82] as const;
const SOLO_TRACK_CLEARANCE_M = 120;

let railTracksCache: Array<[string, StitchedTrack]> | null = null;
function getRailTracks(): Array<[string, StitchedTrack]> {
  if (!railTracksCache) {
    railTracksCache = [...getStitchedTracks().entries()].filter(([id]) => id !== "grey");
  }
  return railTracksCache;
}

function pickCalloutCorner(bearingDeg: number): CalloutCorner {
  const theta = ((bearingDeg % 180) + 180) % 180;
  // SW–NE corridors look clearer with the box SE of the track (pointing top-left at it).
  return theta >= 15 && theta < 65 ? "top-left" : "bottom-left";
}

function pickChipAnchor(
  lineId: string,
  range: { geo: LineGeometry; lo: number; hi: number },
): { lat: number; lng: number; segBearingFwd: number } {
  const span = range.hi - range.lo;
  const railTracks = getRailTracks();
  let best = sampleTrackAtDistance(range.geo.track, (range.lo + range.hi) / 2);
  let bestScore = -Infinity;

  for (const frac of CHIP_ANCHOR_FRACTIONS) {
    const pt = sampleTrackAtDistance(range.geo.track, range.lo + frac * span);
    const isSolo = !railTracks.some(([otherId, otherTrack]) => {
      if (otherId === lineId) return false;
      const proj = projectOntoTrack(otherTrack, pt.lat, pt.lng);
      return proj !== null && proj.perpDistM <= SOLO_TRACK_CLEARANCE_M;
    });
    let nearestStationM = Infinity;
    for (const stCoord of stationPoints.values()) {
      const d = distM([pt.lng, pt.lat], stCoord);
      if (d < nearestStationM) nearestStationM = d;
    }
    const score = (isSolo ? 1000 : 0) + Math.min(nearestStationM, 1500) - Math.abs(frac - 0.5) * 600;
    if (score > bestScore) {
      bestScore = score;
      best = pt;
    }
  }
  return best;
}

/** Glow lines under delayed stretches, and one chip point at the middle of every stretch. */
export function buildDisruptionsGeoJson(disruptions: readonly Disruption[]) {
  type Feature = {
    type: "Feature";
    properties: DisruptionFeatureProperties;
    geometry: { type: "LineString"; coordinates: Coord[] } | { type: "Point"; coordinates: Coord };
  };
  const features: Feature[] = [];
  for (const d of disruptions) {
    const first = d.stationIds[0] ?? "";
    const last = d.stationIds.at(-1) ?? "";
    const range = stretchRange(d.lineId, first, last);
    if (!range) continue;
    const label = disruptionLabel(d);
    const base = { disruptionId: d.id, kind: d.kind, id: d.lineId, label };
    if (d.kind === "delayed") {
      for (const piece of sliceLineBetween(d.lineId, first, last)) {
        features.push({
          type: "Feature",
          properties: { ...base, offset: piece.offset },
          geometry: { type: "LineString", coordinates: piece.coordinates },
        });
      }
    }
    const anchorPt = pickChipAnchor(d.lineId, range);
    features.push({
      type: "Feature",
      properties: { ...base, offset: 0, anchor: pickCalloutCorner(anchorPt.segBearingFwd) },
      geometry: { type: "Point", coordinates: [anchorPt.lng, anchorPt.lat] },
    });
  }
  return { type: "FeatureCollection" as const, features };
}

const lineOrderCache = new Map<string, string[]>();

/** A line's station ids in direction 0's order (the timetable scan runs once per line). */
function lineOrder(lineId: string): string[] {
  let order = lineOrderCache.get(lineId);
  if (!order) {
    order = getOrderedStationsForLine(lineId).stations.map((s) => s.id);
    lineOrderCache.set(lineId, order);
  }
  return order;
}

const stationLabel = (id: string) => stationLabels.get(id) ?? getStationName(id);

/** The chip's words (docs/DISRUPTIONS.md §3), written from the disruption's fields. */
export function disruptionLabel(d: Disruption): string {
  const line = lineById.get(d.lineId)?.name ?? d.lineId;
  const first = stationLabel(d.stationIds[0] ?? "");
  const last = stationLabel(d.stationIds.at(-1) ?? "");

  if (d.kind === "no-service") {
    const order = lineOrder(d.lineId);
    const whole = order.length > 0 && order.every((id) => d.stationIds.includes(id));
    // Canceled trains say nothing about how long it lasts; the schedule does.
    const when =
      d.cause !== "schedule"
        ? ""
        : d.untilSec !== undefined
          ? ` until ${formatClockTime(d.untilSec)}`
          : " today";
    const text = whole ? `No ${line} trains${when}` : `No trains ${first}–${last}${when}`;
    return d.busBridge ? `${text}, bus bridge` : text;
  }

  // A held train inside a longer run of late trains reads as the run's delay instead.
  if (d.cause === "held-train" && d.stationIds.length === 2) {
    return `${line} train held near ${first}`;
  }
  const minutes = Math.max(1, Math.round((d.delaySec ?? 0) / 60));
  const order = lineOrder(d.lineId);
  const terminal = d.directionId === 0 ? order.at(-1) : d.directionId === 1 ? order[0] : undefined;
  const toward = terminal ? ` to ${stationLabel(terminal)}` : "";
  return `${line}${toward}, ~${minutes} min late`;
}

/** The "+12" badge beside a live-tracked train 3 or more minutes late, or null. */
export function trainDelayText(train: { delaySec: number; realtime: boolean }): string | null {
  return train.realtime &&
    train.delaySec >= DISRUPTION_THRESHOLDS.badgeDelaySec &&
    isPlausibleDelay(train.delaySec)
    ? `+${Math.round(train.delaySec / 60)}`
    : null;
}

/** Zoomed-out ring weight tier (1 = 3–5m, 2 = 6–9m, 3 = 10+m) for live late trains, or null. */
export function trainDelayTier(train: {
  delaySec: number;
  realtime: boolean;
}): DelayRingTier | null {
  if (
    !train.realtime ||
    train.delaySec < DISRUPTION_THRESHOLDS.badgeDelaySec ||
    !isPlausibleDelay(train.delaySec)
  ) {
    return null;
  }
  const min = Math.round(train.delaySec / 60);
  return min >= 10 ? 3 : min >= 6 ? 2 : 1;
}
