import { describe, expect, it } from "vitest";

import {
  evalTrainTween,
  getStitchedTracks,
  prepareTrainTween,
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

  it("never flips bearing 180 deg backwards when a train's target position regresses along the track", () => {
    const tracks = getStitchedTracks();
    const orangeTrack = tracks.get("orange")!;
    // Between Hayward (37.6697, -122.087) and Bay Fair (37.697, -122.1265), Richmond-bound travels ~317 deg NW.
    const fwdBearing = 317;
    const prev = snapTrainToTrack(
      { lineId: "orange", lat: 37.686, lng: -122.11, bearingDeg: fwdBearing },
      tracks,
    );
    const prevProj = projectOntoTrack(orangeTrack, prev.lat, prev.lng)!;

    // Tiny 10m backward slip (e.g. GTFS-RT ETA revision)
    const tinyBack = snapTrainToTrack(
      { lineId: "orange", lat: prev.lat - 0.00007, lng: prev.lng + 0.00007, bearingDeg: fwdBearing },
      tracks,
    );
    const tinyPrepared = prepareTrainTween(prev, tinyBack, 2_000, tracks);
    for (const alpha of [0, 0.5, 1]) {
      const frame = evalTrainTween(tinyPrepared, alpha);
      const diff = Math.abs((((frame.bearingDeg - fwdBearing) % 360) + 540) % 360 - 180);
      expect(diff, `alpha=${alpha}`).toBeLessThan(30);
    }
    expect(evalTrainTween(tinyPrepared, 1).bearingDeg).toBe(fwdBearing);

    // Larger 300m backward jump (e.g. falling back from socket/detail to an older poll snapshot)
    const staleNext = snapTrainToTrack(
      { lineId: "orange", lat: 37.6838, lng: -122.1072, bearingDeg: fwdBearing },
      tracks,
    );
    const nextProj = projectOntoTrack(orangeTrack, staleNext.lat, staleNext.lng)!;
    expect(nextProj.alongM).not.toBe(prevProj.alongM);

    const regressed = prepareTrainTween(prev, staleNext, 2_000, tracks);
    const mid = evalTrainTween(regressed, 0.5);
    const midDiff = Math.abs((((mid.bearingDeg - fwdBearing) % 360) + 540) % 360 - 180);
    expect(midDiff).toBeLessThan(30);
    // Should snap cleanly to staleNext rather than sliding backwards in reverse for 10s
    expect(mid.lat).toBeCloseTo(staleNext.lat, 5);
    expect(mid.lng).toBeCloseTo(staleNext.lng, 5);
  });

  it("keeps southbound bearing when moving normally in the negative alongM track direction", () => {
    const northTrack: StitchedTrack = {
      coords: [
        [-122.1, 37.65],
        [-122.1, 37.75],
      ],
      alongM: [0, 11_132],
      segBearings: [0],
    };
    const tracks = new Map<string, StitchedTrack>([["orange", northTrack]]);

    const prev = { lineId: "orange", lat: 37.7, lng: -122.1, bearingDeg: 180 };
    const next = { lineId: "orange", lat: 37.698, lng: -122.1, bearingDeg: 180 };
    const mid = tweenTrainAlongTrack(prev, next, 0.5, 2_000, tracks);

    expect(mid.lat).toBeCloseTo(37.699, 4);
    expect(mid.bearingDeg).toBe(180);
  });
});
