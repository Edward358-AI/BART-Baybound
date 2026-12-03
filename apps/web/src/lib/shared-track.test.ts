import { describe, expect, it } from "vitest";

import { deriveSharedTrackFeatures } from "../../scripts/shared-track.mjs";
import { MAP_LINES } from "../generated/map-geo";

/** Build a dense polyline between `(lat0, lng0)` and `(lat1, lng1)` spaced roughly every 20m. */
function segmentPoints(
  lat0: number,
  lng0: number,
  lat1: number,
  lng1: number,
  steps = 40,
): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push([lat0 + (lat1 - lat0) * t, lng0 + (lng1 - lng0) * t]);
  }
  return pts;
}

describe("deriveSharedTrackFeatures", () => {
  it("deduplicates opposite-direction overlapping lines into one centerline with symmetric offsets", () => {
    const lineA = segmentPoints(37.75, -122.4, 37.765, -122.4, 80);
    const lineB = [...lineA].reverse().map(([lat, lng]): [number, number] => [lat, lng + 0.00015]);
    const features = deriveSharedTrackFeatures(
      [
        { id: "alpha", color: "#111111" },
        { id: "beta", color: "#222222" },
      ],
      new Map([
        ["alpha", lineA],
        ["beta", lineB],
      ]),
    );

    expect(features).toHaveLength(2);
    expect(features[0]?.geometry.coordinates).toEqual(features[1]?.geometry.coordinates);
    expect(features.map((f) => f.properties.offset).sort((a, b) => a - b)).toEqual([-0.5, 0.5]);
  });

  it("assigns centered slots [-1, 0, 1] and [-1.5, -0.5, 0.5, 1.5] for 3- and 4-line trunks", () => {
    const trunk = segmentPoints(37.75, -122.42, 37.77, -122.4, 100);
    const three = deriveSharedTrackFeatures(
      [
        { id: "a", color: "#111" },
        { id: "b", color: "#222" },
        { id: "c", color: "#333" },
      ],
      new Map([
        ["a", trunk],
        ["b", trunk],
        ["c", trunk],
      ]),
    );
    expect(three.map((f) => f.properties.offset)).toEqual([-1, 0, 1]);

    const four = deriveSharedTrackFeatures(
      [
        { id: "a", color: "#111" },
        { id: "b", color: "#222" },
        { id: "c", color: "#333" },
        { id: "d", color: "#444" },
      ],
      new Map([
        ["a", trunk],
        ["b", trunk],
        ["c", trunk],
        ["d", trunk],
      ]),
    );
    expect(four.map((f) => f.properties.offset)).toEqual([-1.5, -0.5, 0.5, 1.5]);
  });

  it("does not merge perpendicular meeting lines into a shared-track bundle", () => {
    const northSouth = segmentPoints(37.74, -122.2, 37.76, -122.2, 80);
    const eastWest = segmentPoints(37.75, -122.21, 37.75, -122.2, 50);
    const features = deriveSharedTrackFeatures(
      [
        { id: "main", color: "#111111" },
        { id: "spur", color: "#222222" },
      ],
      new Map([
        ["main", northSouth],
        ["spur", eastWest],
      ]),
    );

    expect(features).toHaveLength(2);
    expect(features.every((f) => f.properties.offset === 0)).toBe(true);
  });

  it("splits a Y-junction into a 2-line trunk and two 1-line branches stitched at the fork", () => {
    const trunk = segmentPoints(37.75, -122.4, 37.765, -122.4, 80);
    const northWestBranch = segmentPoints(37.765, -122.4, 37.78, -122.415, 80);
    const northEastBranch = segmentPoints(37.765, -122.4, 37.78, -122.385, 80);

    const features = deriveSharedTrackFeatures(
      [
        { id: "west", color: "#111111" },
        { id: "east", color: "#222222" },
      ],
      new Map([
        ["west", [...trunk, ...northWestBranch.slice(1)]],
        ["east", [...trunk, ...northEastBranch.slice(1)]],
      ]),
    );

    const trunkFeatures = features.filter((f) => f.properties.offset !== 0);
    const soloFeatures = features.filter((f) => f.properties.offset === 0);
    expect(trunkFeatures).toHaveLength(2);
    expect(soloFeatures).toHaveLength(2);

    // Every corridor meeting at the fork shares the exact stitched junction coordinate.
    const trunkEnd = trunkFeatures[0]?.geometry.coordinates.at(-1);
    const soloStarts = soloFeatures.map((f) => f.geometry.coordinates[0]);
    expect(trunkEnd).toBeDefined();
    expect(soloStarts).toEqual([trunkEnd, trunkEnd]);
  });
});

describe("generated MAP_LINES shared-track offsets", () => {
  it("covers all six rail lines without degenerate or duplicate-point geometries", () => {
    const lineIds = new Set(MAP_LINES.features.map((f) => f.properties.id));
    expect(lineIds).toEqual(new Set(["yellow", "orange", "red", "green", "blue", "grey"]));

    for (const f of MAP_LINES.features) {
      const coords = f.geometry.coordinates;
      expect(coords.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < coords.length; i++) {
        expect(coords[i]).not.toEqual(coords[i - 1]);
      }
    }
  });

  it("gives every shared corridor distinct symmetric centered offsets", () => {
    const byGeometry = new Map<string, number[]>();
    for (const f of MAP_LINES.features) {
      const key = JSON.stringify(f.geometry.coordinates);
      const list = byGeometry.get(key) ?? [];
      list.push(f.properties.offset);
      byGeometry.set(key, list);
    }

    const sizes = new Set<number>();
    for (const offsets of byGeometry.values()) {
      sizes.add(offsets.length);
      const sorted = [...offsets].sort((a, b) => a - b);
      const expected = sorted.map((_, i) => i - (sorted.length - 1) / 2);
      expect(sorted).toEqual(expected);
    }

    // BART has 1-, 2-, 3-, and 4-line corridors (Transbay Tube / Market St).
    expect(sizes).toEqual(new Set([1, 2, 3, 4]));
  });
});
