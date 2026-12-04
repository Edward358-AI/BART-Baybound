/**
 * Build the canonical `/map` URL synced via `history.replaceState`.
 * Only persistent view context (`line`, `sync`) is written back to the URL;
 * ephemeral `train`/`follow`/`station` deep-link params are intentionally omitted
 * so returning to `/map` via Back or the settings toggle never re-selects an old train.
 */
export function buildMapSyncUrl(options: {
  line?: string | null;
  sync?: string | null;
}): string {
  const params = new URLSearchParams();
  if (options.line) params.set("line", options.line);
  if (options.sync) params.set("sync", options.sync);
  const qs = params.toString();
  return qs ? `/map?${qs}` : "/map";
}

/** Deep-link to `/map` with a train selected and auto-followed. */
export function buildFollowTrainMapHref(tripId: string): string {
  return `/map?train=${encodeURIComponent(tripId)}&follow=1`;
}
