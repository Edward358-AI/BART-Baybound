import type { SnapshotMeta } from "./types";

// Countdowns compare server times with "now", so a device clock that runs a few minutes fast
// shows every train as "Leaving". Every response carries the server's time
// (`updatedAtMs + ageMs`); "now" is the device clock plus the gap measured at the last one
// (OFFLINE.md §4.5). Network latency makes it a fraction of a second behind, which is fine.
let offsetMs = 0;

/** Record the server's clock from a response's snapshot, received at `deviceNowMs`. */
export function noteServerTime(snapshot: SnapshotMeta, deviceNowMs: number = Date.now()): void {
  if (snapshot.updatedAtMs === null || snapshot.ageMs === null) return;
  offsetMs = snapshot.updatedAtMs + snapshot.ageMs - deviceNowMs;
}

/** The server's "now" in epoch ms, from the device clock plus the last measured offset. */
export function serverNowMs(deviceNowMs: number = Date.now()): number {
  return deviceNowMs + offsetMs;
}
