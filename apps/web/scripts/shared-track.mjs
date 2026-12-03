// Derive canonical corridors and symmetric offsets for rail lines sharing track.

const SHARE_RADIUS_M = 55;
const MIN_COS_PARALLEL = 0.7;
const MIN_RUN_M = 150;
const JUNCTION_SNAP_M = 150;
const REPLACE_ENDPOINT_M = 40;
const TANGENT_LOOKAHEAD_M = 150;
const MAX_EXACT_PERMUTATION_LINES = 7;

const M_PER_DEG_LAT = 111320;
const LAT_BOX_DEG = 0.0007;
const LNG_BOX_DEG = 0.0009;

/** @typedef {{ id: string, color: string }} RailLineInput */
/** @typedef {readonly [number, number, number?]} RawShapePoint */
/** @typedef {{ type: "Feature", properties: { id: string, color: string, offset: number }, geometry: { type: "LineString", coordinates: [number, number][] } }} MapLineFeature */

/**
 * Perpendicular squared Euclidean distance from point `p` to segment `a`-`b` in planar coords `[x, y, ...]`.
 * @param {readonly number[]} p
 * @param {readonly number[]} a
 * @param {readonly number[]} b
 */
export function perpDistSq(p, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  if (dx === 0 && dy === 0) {
    return (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2;
  }
  const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy);
  const clamped = Math.max(0, Math.min(1, t));
  const projX = a[0] + clamped * dx;
  const projY = a[1] + clamped * dy;
  return (p[0] - projX) ** 2 + (p[1] - projY) ** 2;
}

/**
 * Simplify a polyline using Douglas-Peucker while preserving first and last vertices.
 * @template {readonly number[]} T
 * @param {readonly T[]} points
 * @param {number} tolerance
 * @returns {T[]}
 */
export function simplifyDouglasPeucker(points, tolerance) {
  if (points.length <= 2) return [...points];
  const tolSq = tolerance * tolerance;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack = [[0, points.length - 1]];
  while (stack.length > 0) {
    const pair = stack.pop();
    if (!pair) break;
    const [start, end] = pair;
    let maxDist = 0;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const d = perpDistSq(points[i], points[start], points[end]);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > tolSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  /** @type {T[]} */
  const out = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

/** @param {number} n */
function round6(n) {
  return Number(n.toFixed(6));
}

/**
 * Deduplicate consecutive identical `[lat, lng]` shape points (e.g. station dwell duplicates).
 * @param {readonly RawShapePoint[]} pts
 * @returns {[number, number][]}
 */
function dedupeRawPoints(pts) {
  /** @type {[number, number][]} */
  const out = [];
  for (const pt of pts) {
    const prev = out[out.length - 1];
    if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
      out.push([pt[0], pt[1]]);
    }
  }
  return out;
}

/**
 * Planar Euclidean distance in meters between `[lat, lng]` points.
 * @param {readonly [number, number]} a
 * @param {readonly [number, number]} b
 * @param {number} mPerDegLng
 */
function distM(a, b, mPerDegLng) {
  const dy = (b[0] - a[0]) * M_PER_DEG_LAT;
  const dx = (b[1] - a[1]) * mPerDegLng;
  return Math.hypot(dx, dy);
}

/**
 * Unit tangent vector `[tx, ty]` (east, north) at vertex `i`.
 * @param {readonly [number, number][]} pts
 * @param {number} i
 * @param {number} mPerDegLng
 * @returns {[number, number]}
 */
function vertexTangent(pts, i, mPerDegLng) {
  const prev = pts[Math.max(0, i - 1)];
  const next = pts[Math.min(pts.length - 1, i + 1)];
  const dx = (next[1] - prev[1]) * mPerDegLng;
  const dy = (next[0] - prev[0]) * M_PER_DEG_LAT;
  const len = Math.hypot(dx, dy) || 1;
  return [dx / len, dy / len];
}

/**
 * Compute path length in meters across `[start, end]` inclusive.
 * @param {readonly [number, number][]} pts
 * @param {number} start
 * @param {number} end
 * @param {number} mPerDegLng
 */
function runLengthM(pts, start, end, mPerDegLng) {
  let sum = 0;
  for (let i = start; i < end; i++) {
    sum += distM(pts[i], pts[i + 1], mPerDegLng);
  }
  return sum;
}

/**
 * Group a line's vertices into smooth runs labeled by overlapping rail lines.
 * @param {string} lineId
 * @param {readonly RailLineInput[]} railLines
 * @param {Map<string, [number, number][]>} cleanShapes
 * @param {Map<string, [number, number][]>} tangentsByLine
 * @param {number} mPerDegLng
 */
function classifyLineRuns(lineId, railLines, cleanShapes, tangentsByLine, mPerDegLng) {
  const pts = cleanShapes.get(lineId) ?? [];
  const tans = tangentsByLine.get(lineId) ?? [];
  if (pts.length < 2) return [];

  /** @type {string[][]} */
  const vertexMembers = new Array(pts.length);
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const tp = tans[i];
    /** @type {string[]} */
    const present = [];
    for (const other of railLines) {
      if (other.id === lineId) {
        present.push(other.id);
        continue;
      }
      const opts = cleanShapes.get(other.id) ?? [];
      const otans = tangentsByLine.get(other.id) ?? [];
      let matched = false;
      for (let j = 0; j < opts.length; j++) {
        const q = opts[j];
        if (Math.abs(q[0] - p[0]) > LAT_BOX_DEG || Math.abs(q[1] - p[1]) > LNG_BOX_DEG) {
          continue;
        }
        if (distM(p, q, mPerDegLng) <= SHARE_RADIUS_M) {
          const dot = Math.abs(tp[0] * otans[j][0] + tp[1] * otans[j][1]);
          if (dot >= MIN_COS_PARALLEL) {
            matched = true;
            break;
          }
        }
      }
      if (matched) present.push(other.id);
    }
    vertexMembers[i] = present;
  }

  /** @type {{ key: string, members: string[], start: number, end: number }[]} */
  const runs = [];
  for (let i = 0; i < vertexMembers.length; i++) {
    const members = vertexMembers[i];
    const key = members.join("+");
    const last = runs[runs.length - 1];
    if (!last || last.key !== key) {
      runs.push({ key, members, start: i, end: i });
    } else {
      last.end = i;
    }
  }

  // Smooth transient single-point or crossing-zone flips shorter than MIN_RUN_M.
  let changed = true;
  while (changed && runs.length > 1) {
    changed = false;
    for (let i = 0; i < runs.length; i++) {
      if (runLengthM(pts, runs[i].start, runs[i].end, mPerDegLng) >= MIN_RUN_M) continue;
      const left = runs[i - 1];
      const right = runs[i + 1];
      if (left && right && left.key === right.key) {
        left.end = right.end;
        runs.splice(i, 2);
      } else if (
        left &&
        (!right ||
          runLengthM(pts, left.start, left.end, mPerDegLng) >=
            runLengthM(pts, right.start, right.end, mPerDegLng))
      ) {
        left.end = runs[i].end;
        runs.splice(i, 1);
      } else if (right) {
        right.start = runs[i].start;
        runs.splice(i, 1);
      }
      changed = true;
      break;
    }
  }

  return runs;
}

/**
 * @typedef {{
 *   index: number,
 *   owner: string,
 *   members: string[],
 *   memberSet: Set<string>,
 *   pts: [number, number][],
 *   startCluster: number,
 *   endCluster: number,
 * }} Corridor
 */

/**
 * Stitch nearby corridor endpoints that share at least one line to a shared centroid point.
 * @param {Corridor[]} corridors
 * @param {number} mPerDegLng
 */
function stitchJunctionEndpoints(corridors, mPerDegLng) {
  /** @type {{ corridorIdx: number, endKind: "start" | "end", pt: [number, number] }[]} */
  const endpoints = [];
  for (const c of corridors) {
    endpoints.push({ corridorIdx: c.index, endKind: "start", pt: c.pts[0] });
    endpoints.push({ corridorIdx: c.index, endKind: "end", pt: c.pts[c.pts.length - 1] });
  }

  const visited = new Uint8Array(endpoints.length);
  const clusterOf = new Int32Array(endpoints.length);
  let clusterCount = 0;

  for (let i = 0; i < endpoints.length; i++) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = 1;
    const component = [];
    while (queue.length > 0) {
      const curr = queue.shift();
      if (curr === undefined) break;
      component.push(curr);
      const epA = endpoints[curr];
      const corrA = corridors[epA.corridorIdx];
      for (let j = 0; j < endpoints.length; j++) {
        if (visited[j]) continue;
        const epB = endpoints[j];
        if (epA.corridorIdx === epB.corridorIdx) continue;
        const corrB = corridors[epB.corridorIdx];
        let sharesLine = false;
        for (const m of corrA.members) {
          if (corrB.memberSet.has(m)) {
            sharesLine = true;
            break;
          }
        }
        if (!sharesLine) continue;
        if (distM(epA.pt, epB.pt, mPerDegLng) <= JUNCTION_SNAP_M) {
          visited[j] = 1;
          queue.push(j);
        }
      }
    }

    const clusterId = clusterCount++;
    for (const idx of component) {
      clusterOf[idx] = clusterId;
      const ep = endpoints[idx];
      if (ep.endKind === "start") corridors[ep.corridorIdx].startCluster = clusterId;
      else corridors[ep.corridorIdx].endCluster = clusterId;
    }

    if (component.length < 2) continue;
    let sumLat = 0;
    let sumLng = 0;
    for (const idx of component) {
      sumLat += endpoints[idx].pt[0];
      sumLng += endpoints[idx].pt[1];
    }
    /** @type {[number, number]} */
    const centroid = [sumLat / component.length, sumLng / component.length];

    for (const idx of component) {
      const ep = endpoints[idx];
      const corr = corridors[ep.corridorIdx];
      const d = distM(ep.pt, centroid, mPerDegLng);
      if (d < 0.05) continue;
      if (ep.endKind === "start") {
        if (d <= REPLACE_ENDPOINT_M) corr.pts[0] = centroid;
        else corr.pts.unshift(centroid);
      } else {
        if (d <= REPLACE_ENDPOINT_M) corr.pts[corr.pts.length - 1] = centroid;
        else corr.pts.push(centroid);
      }
    }
  }

  return clusterCount;
}

/**
 * Orient corridors consistently across shared junctions so parallel slot order stays aligned.
 * @param {Corridor[]} corridors
 * @param {number} mPerDegLng
 */
function orientCorridorsByFlow(corridors, mPerDegLng) {
  // Process most-shared corridors first so major trunk corridors anchor connected components.
  const orderByWeight = [...corridors].sort(
    (a, b) => b.members.length - a.members.length || b.pts.length - a.pts.length,
  );
  const oriented = new Uint8Array(corridors.length);

  /** @param {Corridor} c */
  const reverseCorridor = (c) => {
    c.pts.reverse();
    const tmp = c.startCluster;
    c.startCluster = c.endCluster;
    c.endCluster = tmp;
  };

  for (const root of orderByWeight) {
    if (oriented[root.index]) continue;
    const first = root.pts[0];
    const last = root.pts[root.pts.length - 1];
    const score = (last[0] - first[0]) * M_PER_DEG_LAT + (last[1] - first[1]) * mPerDegLng;
    if (score < 0) reverseCorridor(root);
    oriented[root.index] = 1;

    const queue = [root];
    while (queue.length > 0) {
      const curr = queue.shift();
      if (!curr) break;
      for (const next of corridors) {
        if (oriented[next.index]) continue;
        let sharesLine = false;
        for (const m of curr.members) {
          if (next.memberSet.has(m)) {
            sharesLine = true;
            break;
          }
        }
        if (!sharesLine) continue;

        if (curr.endCluster === next.endCluster || curr.startCluster === next.startCluster) {
          reverseCorridor(next);
          oriented[next.index] = 1;
          queue.push(next);
        } else if (curr.endCluster === next.startCluster || curr.startCluster === next.endCluster) {
          oriented[next.index] = 1;
          queue.push(next);
        }
      }
    }
  }
}

/**
 * Outward bearing (radians CCW from East) leaving a corridor's end, measured past any short
 * stitched junction stub so the bearing follows true track geometry.
 * @param {readonly [number, number][]} pts
 * @param {"start" | "end"} endKind
 * @param {number} mPerDegLng
 */
function outwardAngleRad(pts, endKind, mPerDegLng) {
  if (endKind === "start") {
    const anchorIdx = pts.length > 2 ? 1 : 0;
    const anchor = pts[anchorIdx];
    let target = pts[pts.length - 1];
    for (let i = anchorIdx + 1; i < pts.length; i++) {
      if (distM(anchor, pts[i], mPerDegLng) >= TANGENT_LOOKAHEAD_M) {
        target = pts[i];
        break;
      }
    }
    return Math.atan2(
      (target[0] - anchor[0]) * M_PER_DEG_LAT,
      (target[1] - anchor[1]) * mPerDegLng,
    );
  }
  const anchorIdx = pts.length > 2 ? pts.length - 2 : pts.length - 1;
  const anchor = pts[anchorIdx];
  let target = pts[0];
  for (let i = anchorIdx - 1; i >= 0; i--) {
    if (distM(anchor, pts[i], mPerDegLng) >= TANGENT_LOOKAHEAD_M) {
      target = pts[i];
      break;
    }
  }
  return Math.atan2((target[0] - anchor[0]) * M_PER_DEG_LAT, (target[1] - anchor[1]) * mPerDegLng);
}

/**
 * Count pairwise planar chord crossings at one junction for a candidate global line order.
 * @param {{ ports: { outwardRad: number, dir: 1 | -1, members: string[] }[] }} junction
 * @param {Map<string, number>} rankByLine
 */
function countJunctionCrossings(junction, rankByLine) {
  const sortedPorts = [...junction.ports].sort((a, b) => a.outwardRad - b.outwardRad);
  /** @type {string[]} */
  const circle = [];
  for (const port of sortedPorts) {
    const ordered = [...port.members].sort(
      (a, b) => (rankByLine.get(a) ?? 0) - (rankByLine.get(b) ?? 0),
    );
    // Outgoing ports list ascending rank clockwise -> descending CCW; incoming ports reverse back.
    if (port.dir === 1) ordered.reverse();
    for (const m of ordered) circle.push(m);
  }

  /** @type {Map<string, number[]>} */
  const positions = new Map();
  for (let i = 0; i < circle.length; i++) {
    const lineId = circle[i];
    const list = positions.get(lineId);
    if (list) list.push(i);
    else positions.set(lineId, [i]);
  }

  /** @type {[number, number][]} */
  const chords = [];
  for (const pos of positions.values()) {
    if (pos.length === 2) chords.push([pos[0], pos[1]]);
  }

  let crossings = 0;
  for (let i = 0; i < chords.length; i++) {
    const [a1, a2] = chords[i];
    for (let j = i + 1; j < chords.length; j++) {
      const [b1, b2] = chords[j];
      const b1Inside = b1 > a1 && b1 < a2;
      const b2Inside = b2 > a1 && b2 < a2;
      if (b1Inside !== b2Inside) crossings++;
    }
  }
  return crossings;
}

/**
 * Choose a global line order that minimizes planar crossings across all multi-corridor junctions.
 * @param {Corridor[]} corridors
 * @param {number} clusterCount
 * @param {readonly RailLineInput[]} railLines
 * @param {number} mPerDegLng
 * @returns {Map<string, number>}
 */
function deriveOptimalLineRank(corridors, clusterCount, railLines, mPerDegLng) {
  const defaultRank = new Map(railLines.map((l, i) => [l.id, i]));

  /** @type {{ weight: number, ports: { outwardRad: number, dir: 1 | -1, members: string[] }[] }[]} */
  const junctions = [];
  for (let cid = 0; cid < clusterCount; cid++) {
    /** @type {{ outwardRad: number, dir: 1 | -1, members: string[] }[]} */
    const ports = [];
    for (const c of corridors) {
      if (c.startCluster === cid) {
        ports.push({
          outwardRad: outwardAngleRad(c.pts, "start", mPerDegLng),
          dir: 1,
          members: c.members,
        });
      }
      if (c.endCluster === cid) {
        ports.push({
          outwardRad: outwardAngleRad(c.pts, "end", mPerDegLng),
          dir: -1,
          members: c.members,
        });
      }
    }
    if (ports.length >= 2) {
      const weight = ports.reduce((max, p) => Math.max(max, p.members.length), 0);
      junctions.push({ weight, ports });
    }
  }

  const sharedSet = new Set();
  for (const c of corridors) {
    if (c.members.length >= 2) {
      for (const m of c.members) sharedSet.add(m);
    }
  }
  const sharedLines = railLines.map((l) => l.id).filter((id) => sharedSet.has(id));
  if (
    junctions.length === 0 ||
    sharedLines.length < 2 ||
    sharedLines.length > MAX_EXACT_PERMUTATION_LINES
  ) {
    return defaultRank;
  }

  const soloLines = railLines.map((l) => l.id).filter((id) => !sharedSet.has(id));
  const maxWeight = junctions.reduce((m, j) => Math.max(m, j.weight), 0);

  let bestOrder = sharedLines;
  let bestScore = Infinity;
  let bestHeavyCrossings = Infinity;

  /** @param {string[]} current @param {string[]} remaining */
  const search = (current, remaining) => {
    if (remaining.length === 0) {
      const rank = new Map();
      current.forEach((id, idx) => rank.set(id, idx));
      soloLines.forEach((id, idx) => rank.set(id, current.length + idx));
      let total = 0;
      let heavy = 0;
      for (const j of junctions) {
        const c = countJunctionCrossings(j, rank);
        total += c;
        if (j.weight === maxWeight) heavy += c;
      }
      if (total < bestScore || (total === bestScore && heavy < bestHeavyCrossings)) {
        bestScore = total;
        bestHeavyCrossings = heavy;
        bestOrder = [...current];
      }
      return;
    }
    for (let i = 0; i < remaining.length; i++) {
      current.push(remaining[i]);
      search(current, [...remaining.slice(0, i), ...remaining.slice(i + 1)]);
      current.pop();
    }
  };
  search([], sharedLines);

  const finalRank = new Map();
  bestOrder.forEach((id, idx) => finalRank.set(id, idx));
  soloLines.forEach((id, idx) => finalRank.set(id, bestOrder.length + idx));
  return finalRank;
}

/**
 * Derive deduplicated shared-track map features with symmetric centered `offset` values.
 * Lines that travel together along overlapping GTFS shapes share one canonical centerline
 * oriented consistently across junctions so side-by-side strokes never stack or overlap.
 *
 * @param {readonly RailLineInput[]} railLines
 * @param {Map<string, readonly RawShapePoint[]>} selectedShapes
 * @param {{ tolerance?: number }} [options]
 * @returns {MapLineFeature[]}
 */
export function deriveSharedTrackFeatures(railLines, selectedShapes, options = {}) {
  const tolerance = options.tolerance ?? 0.00004;
  if (railLines.length === 0) return [];

  let minLat = Infinity;
  let maxLat = -Infinity;
  /** @type {Map<string, [number, number][]>} */
  const cleanShapes = new Map();

  for (const line of railLines) {
    const cleaned = dedupeRawPoints(selectedShapes.get(line.id) ?? []);
    cleanShapes.set(line.id, cleaned);
    for (const [lat] of cleaned) {
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
  }

  if (!Number.isFinite(minLat)) return [];

  const centerLat = (minLat + maxLat) / 2;
  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  const mPerDegLng = M_PER_DEG_LAT * cosLat;

  /** @type {Map<string, [number, number][]>} */
  const tangentsByLine = new Map();
  for (const line of railLines) {
    const pts = cleanShapes.get(line.id) ?? [];
    tangentsByLine.set(
      line.id,
      pts.map((_, i) => vertexTangent(pts, i, mPerDegLng)),
    );
  }

  const lineById = new Map(railLines.map((l) => [l.id, l]));

  /** @type {Corridor[]} */
  const corridors = [];
  for (const line of railLines) {
    const pts = cleanShapes.get(line.id) ?? [];
    const runs = classifyLineRuns(line.id, railLines, cleanShapes, tangentsByLine, mPerDegLng);
    for (const run of runs) {
      // Emit each corridor once using its first member in `railLines` order as canonical geometry.
      if (run.members[0] !== line.id || run.end <= run.start) continue;
      corridors.push({
        index: corridors.length,
        owner: line.id,
        members: run.members,
        memberSet: new Set(run.members),
        pts: pts.slice(run.start, run.end + 1).map(([lat, lng]) => [lat, lng]),
        startCluster: -1,
        endCluster: -1,
      });
    }
  }

  const clusterCount = stitchJunctionEndpoints(corridors, mPerDegLng);
  orientCorridorsByFlow(corridors, mPerDegLng);
  const rankByLine = deriveOptimalLineRank(corridors, clusterCount, railLines, mPerDegLng);

  /** @type {MapLineFeature[]} */
  const features = [];
  for (const corr of corridors) {
    const projected = corr.pts.map(([lat, lng]) => [lng * cosLat, lat, lng]);
    const simplified = simplifyDouglasPeucker(projected, tolerance);
    /** @type {[number, number][]} */
    const coordinates = [];
    for (const [, lat, lng] of simplified) {
      const coord = /** @type {[number, number]} */ ([round6(lng), round6(lat)]);
      const prev = coordinates[coordinates.length - 1];
      if (!prev || prev[0] !== coord[0] || prev[1] !== coord[1]) {
        coordinates.push(coord);
      }
    }
    if (coordinates.length < 2) continue;

    const orderedMembers = [...corr.members].sort(
      (a, b) => (rankByLine.get(a) ?? 0) - (rankByLine.get(b) ?? 0),
    );
    const n = orderedMembers.length;
    for (let i = 0; i < n; i++) {
      const line = lineById.get(orderedMembers[i]);
      if (!line) continue;
      const offset = Number((i - (n - 1) / 2).toFixed(2));
      features.push({
        type: "Feature",
        properties: { id: line.id, color: line.color, offset },
        geometry: { type: "LineString", coordinates },
      });
    }
  }

  return features;
}
