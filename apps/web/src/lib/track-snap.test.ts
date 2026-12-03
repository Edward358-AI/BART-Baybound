import { describe, expect, it } from "vitest";

import {
  getStitchedTracks,
  projectOntoTrack,
  snapTrainToTrack,
  tweenTrainAlongTrack,
  type StitchedTrack,
} from "./track-snap";

describe("track-snap", () => {
  it("stitches every rail line in MAP_LINES into one continuous track chain", () => {
    const tracks = getStitchedTracks();
    for (const lineId of ["red", "yellow", "blue", "green", "orange", "grey"]) {
      const track = tracks.get(lineId);
      expect(track, lineId).toBeDefined();
      expect(track!.coords.length).toBeGreaterThan(10);
      expect(track!.alongM[track!.alongM.length - 1]!).toBeGreaterThan(3_000);
    }
  });

  it("snaps a slightly off-corridor point onto the rendered track and leaves far points alone", () => {
    const tracks = getStitchedTracks();
    const yellowTrack = tracks.get("yellow")!;

    // Raw 001A_shp point on the Oakland Wye curve where MAP_LINES differs by ~29m
    const offTrack = { lineId: "yellow", lat: 37.800839, lng: -122.2733 };
    const beforeProj = projectOntoTrack(yellowTrack, offTrack.lat, offTrack.lng)!;
    expect(beforeProj.perpDistM).toBeGreaterThan(10);
    expect(beforeProj.perpDistM).toBeLessThan(60);

    const snapped = snapTrainToTrack(offTrack);
    const afterProj = projectOntoTrack(yellowTrack, snapped.lat, snapped.lng)!;
    expect(afterProj.perpDistM).toBeLessThan(0.5);

    // Points > 150m away or for unknown lines stay untouched
    const farPoint = { lineId: "yellow", lat: 37.805, lng: -122.273 };
    expect(snapTrainToTrack(farPoint)).toEqual(farPoint);

    const unknownLine = { lineId: "purple", lat: offTrack.lat, lng: offTrack.lng };
    expect(snapTrainToTrack(unknownLine)).toEqual(unknownLine);
  });

  it("tweens along the Oakland Wye curve rather than cutting across the chord", () => {
    const tracks = getStitchedTracks();
    const yellowTrack = tracks.get("yellow")!;

    // 12TH entrance (~37.8031, -122.2719) -> curved 7th St leg (~37.7990, -122.2791)
    const prev = snapTrainToTrack({
      lineId: "yellow",
      lat: 37.8031,
      lng: -122.2719,
      bearingDeg: 210,
    });
    const next = snapTrainToTrack({
      lineId: "yellow",
      lat: 37.799,
      lng: -122.2791,
      bearingDeg: 295,
    });

    const mid = tweenTrainAlongTrack(prev, next, 0.5, 2_000);
    const midProj = projectOntoTrack(yellowTrack, mid.lat, mid.lng)!;
    expect(midProj.perpDistM).toBeLessThan(0.5);

    // A straight-line chord midpoint sits around lat ~37.80105; the curve bows south below 37.7992.
    const straightMidLat = (prev.lat + next.lat) / 2;
    expect(mid.lat).toBeLessThan(straightMidLat - 0.001);
  });

  it("falls back to linear tweening when track distance vastly exceeds straight distance", () => {
    // Synthetic U-turn loop where two nearby points on opposite arms are far apart along the chain.
    const uTurnTrack: StitchedTrack = {
      coords: [
        [-122.4, 37.7],
        [-122.4, 37.71],
        [-122.3999, 37.71],
        [-122.3999, 37.7],
      ],
      alongM: [0, 1113.2, 1122.0, 2235.2],
      segBearings: [0, 90, 180],
    };
    const tracks = new Map<string, StitchedTrack>([["yellow", uTurnTrack]]);

    const prev = { lineId: "yellow", lat: 37.7005, lng: -122.4, bearingDeg: 0 };
    const next = { lineId: "yellow", lat: 37.7005, lng: -122.3999, bearingDeg: 180 };
    const mid = tweenTrainAlongTrack(prev, next, 0.5, 2_000, tracks);

    // Should stay near lat 37.7005 instead of jumping to the apex at 37.71
    expect(mid.lat).toBeCloseTo(37.7005, 4);
  });
});
