import { MAP_LINES } from "../generated/map-geo";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const M_PER_DEG_LAT = 111_320;
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos(37.75 * DEG_TO_RAD);
const STITCH_TOLERANCE_M = 10;

export const MAX_TRACK_SNAP_M = 150;

export interface StitchedTrack {
  /** `[lng, lat]` coordinates matching GeoJSON `LineString` vertex order. */
  coords: readonly [number, number][];
  /** Cumulative distance (meters) from `coords[0]` at each vertex. */
  alongM: readonly number[];
  /** Forward geographic bearing (`0..360`) for each segment `i -> i + 1`. */
  segBearings: readonly number[];
}

export interface TrackProjection {
  lat: number;
  lng: number;
  alongM: number;
  perpDistM: number;
  segBearingFwd: number;
}

export function approxDistM(lngA: number, latA: number, lngB: number, latB: number): number {
  const dx = (lngB - lngA) * M_PER_DEG_LNG;
  const dy = (latB - latA) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

function bearingDegrees(lat1: number, lng1: number, lat2: number, lng2: number): number {
  if (lat1 === lat2 && lng1 === lng2) return 0;
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dLambda = (lng2 - lng1) * DEG_TO_RAD;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const deg = (Math.atan2(y, x) * RAD_TO_DEG + 360) % 360;
  return Number.isFinite(deg) ? deg : 0;
}

function bearingDeltaDegrees(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

/** Shortest-arc angular interpolation between two bearings in degrees (`0..360`). */
export function interpolateBearing(prevDeg: number, nextDeg: number, alpha: number): number {
  const delta = bearingDeltaDegrees(prevDeg, nextDeg);
  return (prevDeg + delta * alpha + 360) % 360;
}

function alignBearingToReference(trackBearingFwd: number, refBearingDeg: number): number {
  return Math.abs(bearingDeltaDegrees(refBearingDeg, trackBearingFwd)) <= 90
    ? trackBearingFwd
    : (trackBearingFwd + 180) % 360;
}

/**
 * Assemble one continuous `[lng, lat]` polyline from a line's `MAP_LINES` features.
 * Junction ordering splits lines into multiple segments; matching endpoints within 10 m
 * stitches them (including segments like Orange across the Oakland Wye) into one chain.
 */
function stitchSegments(segments: readonly (readonly [number, number][])[]): StitchedTrack | null {
  if (segments.length === 0) return null;
  let chain: [number, number][] = segments[0]!.map((pt) => [pt[0], pt[1]]);
  const rest = segments.slice(1).map((seg) => seg.map((pt) => [pt[0], pt[1]] as [number, number]));

  while (rest.length > 0) {
    let stitched = false;
    const head = chain[0]!;
    const tail = chain[chain.length - 1]!;
    for (let i = 0; i < rest.length; i++) {
      const seg = rest[i]!;
      const segStart = seg[0]!;
      const segEnd = seg[seg.length - 1]!;
      if (approxDistM(tail[0], tail[1], segStart[0], segStart[1]) <= STITCH_TOLERANCE_M) {
        chain.push(...seg.slice(1));
        rest.splice(i, 1);
        stitched = true;
        break;
      }
      if (approxDistM(tail[0], tail[1], segEnd[0], segEnd[1]) <= STITCH_TOLERANCE_M) {
        chain.push(...seg.slice(0, -1).reverse());
        rest.splice(i, 1);
        stitched = true;
        break;
      }
      if (approxDistM(head[0], head[1], segEnd[0], segEnd[1]) <= STITCH_TOLERANCE_M) {
        chain = [...seg.slice(0, -1), ...chain];
        rest.splice(i, 1);
        stitched = true;
        break;
      }
      if (approxDistM(head[0], head[1], segStart[0], segStart[1]) <= STITCH_TOLERANCE_M) {
        chain = [...seg.slice(1).reverse(), ...chain];
        rest.splice(i, 1);
        stitched = true;
        break;
      }
    }
    if (!stitched) {
      return null;
    }
  }

  // Drop duplicate zero-length vertices so every segment has a well-defined tangent.
  const deduped: [number, number][] = [];
  for (const pt of chain) {
    const prev = deduped[deduped.length - 1];
    if (!prev || approxDistM(prev[0], prev[1], pt[0], pt[1]) > 0.05) {
      deduped.push(pt);
    }
  }
  if (deduped.length < 2) return null;

  const alongM = new Array<number>(deduped.length);
  const segBearings = new Array<number>(deduped.length - 1);
  alongM[0] = 0;
  for (let i = 0; i < deduped.length - 1; i++) {
    const a = deduped[i]!;
    const b = deduped[i + 1]!;
    alongM[i + 1] = alongM[i]! + approxDistM(a[0], a[1], b[0], b[1]);
    segBearings[i] = bearingDegrees(a[1], a[0], b[1], b[0]);
  }

  return { coords: deduped, alongM, segBearings };
}

let cachedTracks: Map<string, StitchedTrack> | null = null;

/** Build/return the lazily cached stitched polylines for each line in `MAP_LINES`. */
export function getStitchedTracks(): ReadonlyMap<string, StitchedTrack> {
  if (cachedTracks) return cachedTracks;

  const grouped = new Map<string, (readonly [number, number][])[]>();
  for (const feature of MAP_LINES.features) {
    const lineId = feature.properties.id;
    const list = grouped.get(lineId);
    if (list) {
      list.push(feature.geometry.coordinates);
    } else {
      grouped.set(lineId, [feature.geometry.coordinates]);
    }
  }

  const out = new Map<string, StitchedTrack>();
  for (const [lineId, segs] of grouped) {
    const stitched = stitchSegments(segs);
    if (stitched) {
      out.set(lineId, stitched);
    }
  }
  cachedTracks = out;
  return out;
}

/** Closest point on `track` to `(lat, lng)` in local planar meters. */
export function projectOntoTrack(
  track: StitchedTrack,
  lat: number,
  lng: number,
): TrackProjection | null {
  const { coords, alongM, segBearings } = track;
  if (coords.length < 2) return null;

  let bestDistSq = Infinity;
  let bestLat = lat;
  let bestLng = lng;
  let bestAlongM = 0;
  let bestBearing = 0;

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i]!;
    const b = coords[i + 1]!;
    const dxSeg = (b[0] - a[0]) * M_PER_DEG_LNG;
    const dySeg = (b[1] - a[1]) * M_PER_DEG_LAT;
    const lenSq = dxSeg * dxSeg + dySeg * dySeg;
    if (lenSq <= 0) continue;

    const dxPt = (lng - a[0]) * M_PER_DEG_LNG;
    const dyPt = (lat - a[1]) * M_PER_DEG_LAT;
    const t = Math.min(1, Math.max(0, (dxPt * dxSeg + dyPt * dySeg) / lenSq));
    const projX = t * dxSeg;
    const projY = t * dySeg;
    const dSq = (dxPt - projX) * (dxPt - projX) + (dyPt - projY) * (dyPt - projY);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestLng = a[0] + t * (b[0] - a[0]);
      bestLat = a[1] + t * (b[1] - a[1]);
      bestAlongM = alongM[i]! + t * (alongM[i + 1]! - alongM[i]!);
      bestBearing = segBearings[i]!;
    }
  }

  if (!Number.isFinite(bestDistSq)) return null;
  return {
    lat: bestLat,
    lng: bestLng,
    alongM: bestAlongM,
    perpDistM: Math.sqrt(bestDistSq),
    segBearingFwd: bestBearing,
  };
}

/** Evaluate `(lat, lng)` and forward track tangent at cumulative distance `targetAlongM`. */
export function sampleTrackAtDistance(
  track: StitchedTrack,
  targetAlongM: number,
): { lat: number; lng: number; segBearingFwd: number } {
  const { coords, alongM, segBearings } = track;
  const lastIdx = coords.length - 1;
  if (targetAlongM <= alongM[0]!) {
    return { lat: coords[0]![1], lng: coords[0]![0], segBearingFwd: segBearings[0] ?? 0 };
  }
  if (targetAlongM >= alongM[lastIdx]!) {
    return {
      lat: coords[lastIdx]![1],
      lng: coords[lastIdx]![0],
      segBearingFwd: segBearings[segBearings.length - 1] ?? 0,
    };
  }

  let lo = 0;
  let hi = lastIdx - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const aDist = alongM[mid]!;
    const bDist = alongM[mid + 1]!;
    if (targetAlongM < aDist) {
      hi = mid - 1;
    } else if (targetAlongM > bDist) {
      lo = mid + 1;
    } else {
      const span = bDist - aDist;
      const frac = span > 0 ? (targetAlongM - aDist) / span : 0;
      const a = coords[mid]!;
      const b = coords[mid + 1]!;
      return {
        lat: a[1] + frac * (b[1] - a[1]),
        lng: a[0] + frac * (b[0] - a[0]),
        segBearingFwd: segBearings[mid] ?? 0,
      };
    }
  }

  return { lat: coords[0]![1], lng: coords[0]![0], segBearingFwd: segBearings[0] ?? 0 };
}

/** Snap a train's coordinates onto its line's rendered `MAP_LINES` track when within 150 m. */
export function snapTrainToTrack<T extends { lineId: string; lat: number; lng: number }>(
  train: T,
  tracks: ReadonlyMap<string, StitchedTrack> = getStitchedTracks(),
): T {
  const track = tracks.get(train.lineId);
  if (!track) return train;
  const proj = projectOntoTrack(track, train.lat, train.lng);
  if (!proj || proj.perpDistM > MAX_TRACK_SNAP_M) return train;
  return { ...train, lat: proj.lat, lng: proj.lng };
}

export interface PreparedTrainTween<
  T extends { lineId: string; lat: number; lng: number; bearingDeg: number },
> {
  prev: T;
  next: T;
  track?: StitchedTrack;
  prevAlongM: number;
  deltaAlongM: number;
  trackDistM: number;
}

/** Precomputes a train's curve tween once per poll so `requestAnimationFrame` only samples the curve. */
export function prepareTrainTween<
  T extends { lineId: string; lat: number; lng: number; bearingDeg: number },
>(
  prev: T,
  next: T,
  maxSnapDistanceM: number,
  tracks: ReadonlyMap<string, StitchedTrack> = getStitchedTracks(),
): PreparedTrainTween<T> {
  const straightDistM = approxDistM(prev.lng, prev.lat, next.lng, next.lat);
  if (straightDistM > maxSnapDistanceM) {
    return { prev: next, next, prevAlongM: 0, deltaAlongM: 0, trackDistM: 0 };
  }

  if (straightDistM >= 20 && Math.abs(bearingDeltaDegrees(prev.bearingDeg, next.bearingDeg)) <= 60) {
    const moveBearing = bearingDegrees(prev.lat, prev.lng, next.lat, next.lng);
    if (Math.abs(bearingDeltaDegrees(moveBearing, next.bearingDeg)) >= 135) {
      return { prev: next, next, prevAlongM: 0, deltaAlongM: 0, trackDistM: 0 };
    }
  }

  const track = tracks.get(next.lineId);
  if (track && prev.lineId === next.lineId) {
    const projPrev = projectOntoTrack(track, prev.lat, prev.lng);
    const projNext = projectOntoTrack(track, next.lat, next.lng);
    if (
      projPrev &&
      projNext &&
      projPrev.perpDistM <= MAX_TRACK_SNAP_M &&
      projNext.perpDistM <= MAX_TRACK_SNAP_M
    ) {
      const deltaAlongM = projNext.alongM - projPrev.alongM;
      const trackDistM = Math.abs(deltaAlongM);
      if (trackDistM <= maxSnapDistanceM && trackDistM <= 2.5 * Math.max(straightDistM, 40)) {
        return { prev, next, track, prevAlongM: projPrev.alongM, deltaAlongM, trackDistM };
      }
    }
  }

  return { prev, next, prevAlongM: 0, deltaAlongM: 0, trackDistM: 0 };
}

/** Evaluates a precomputed train tween at fraction `alpha` in `[0, 1]`. */
export function evalTrainTween<
  T extends { lineId: string; lat: number; lng: number; bearingDeg: number },
>(prepared: PreparedTrainTween<T>, alpha: number): T {
  const { prev, next, track, prevAlongM, deltaAlongM, trackDistM } = prepared;
  if (prev === next) return next;
  const t = Math.min(1, Math.max(0, alpha));
  if (track) {
    const sampled = sampleTrackAtDistance(track, prevAlongM + deltaAlongM * t);
    if (t >= 1) {
      return {
        ...next,
        lat: sampled.lat,
        lng: sampled.lng,
        bearingDeg: next.bearingDeg,
      };
    }
    const refBearing =
      Math.abs(bearingDeltaDegrees(prev.bearingDeg, next.bearingDeg)) <= 120
        ? interpolateBearing(prev.bearingDeg, next.bearingDeg, t)
        : next.bearingDeg;
    const bearingDeg =
      trackDistM >= 5 ? alignBearingToReference(sampled.segBearingFwd, refBearing) : refBearing;
    return {
      ...next,
      lat: sampled.lat,
      lng: sampled.lng,
      bearingDeg,
    };
  }

  if (t >= 1) return next;
  return {
    ...next,
    lat: prev.lat + (next.lat - prev.lat) * t,
    lng: prev.lng + (next.lng - prev.lng) * t,
    bearingDeg: interpolateBearing(prev.bearingDeg, next.bearingDeg, t),
  };
}

/**
 * Interpolate a train between `prev` and `next` along its rendered track curve so 10-second
 * tweens stay on bends instead of cutting chords. Falls back to linear `(lat, lng)` if endpoints
 * are disconnected, off-track, or wrap around a turnaround branch (e.g. SFIA wye).
 */
export function tweenTrainAlongTrack<
  T extends { lineId: string; lat: number; lng: number; bearingDeg: number },
>(
  prev: T,
  next: T,
  alpha: number,
  maxSnapDistanceM: number,
  tracks: ReadonlyMap<string, StitchedTrack> = getStitchedTracks(),
): T {
  return evalTrainTween(prepareTrainTween(prev, next, maxSnapDistanceM, tracks), alpha);
}
