let enginePromise: Promise<typeof import("./offline-engine")> | null = null;

/** Lazily loads the timetable/math bundle for offline estimation and warms its SW cache chunk. */
export function loadOfflineEngine() {
  if (!enginePromise) {
    enginePromise = import("./offline-engine").catch((err) => {
      enginePromise = null;
      throw err;
    });
  }
  return enginePromise;
}
