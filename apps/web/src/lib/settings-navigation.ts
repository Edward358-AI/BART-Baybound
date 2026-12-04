export const PREVIOUS_ROUTE_STORAGE_KEY = "tidebound:prev-non-settings-route";

type RouteStorage = Pick<Storage, "getItem" | "setItem">;

function isSettingsRoute(route: string): boolean {
  return (
    route === "/settings" ||
    route.startsWith("/settings/") ||
    route.startsWith("/settings?") ||
    route.startsWith("/settings#")
  );
}

/** Whether `route` is a safe internal non-settings path worth remembering. */
export function shouldRecordPreviousRoute(route: string | null | undefined): route is string {
  if (!route) return false;
  if (!route.startsWith("/") || route.startsWith("//")) return false;
  return !isSettingsRoute(route);
}

/**
 * Target href for the header settings gear icon:
 * - On `/settings`, returns the previously visited non-settings route (or `/` if none).
 * - Anywhere else, returns `/settings`.
 */
export function resolveSettingsGearHref(
  pathname: string,
  previousRoute: string | null | undefined,
): string {
  if (!isSettingsRoute(pathname)) {
    return "/settings";
  }
  return shouldRecordPreviousRoute(previousRoute) ? previousRoute : "/";
}

export function readStoredPreviousRoute(storage: RouteStorage | null | undefined): string | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(PREVIOUS_ROUTE_STORAGE_KEY);
    return shouldRecordPreviousRoute(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeStoredPreviousRoute(
  storage: RouteStorage | null | undefined,
  route: string,
): void {
  if (!storage || !shouldRecordPreviousRoute(route)) return;
  try {
    storage.setItem(PREVIOUS_ROUTE_STORAGE_KEY, route);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}
