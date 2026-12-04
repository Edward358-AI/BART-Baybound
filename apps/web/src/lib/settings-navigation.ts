export const PREVIOUS_ROUTE_STORAGE_KEY = "tidebound:prev-non-settings-route";
export const PREVIOUS_NOTIFICATION_ROUTE_STORAGE_KEY = "tidebound:prev-non-notifications-route";

type RouteStorage = Pick<Storage, "getItem" | "setItem">;

function isSettingsRoute(route: string): boolean {
  return (
    route === "/settings" ||
    route.startsWith("/settings/") ||
    route.startsWith("/settings?") ||
    route.startsWith("/settings#")
  );
}

function isNotificationsRoute(route: string): boolean {
  return (
    route === "/notifications" ||
    route.startsWith("/notifications/") ||
    route.startsWith("/notifications?") ||
    route.startsWith("/notifications#")
  );
}

/** Whether `route` is a safe internal non-settings path worth remembering. */
export function shouldRecordPreviousRoute(route: string | null | undefined): route is string {
  if (!route) return false;
  if (!route.startsWith("/") || route.startsWith("//")) return false;
  return !isSettingsRoute(route);
}

/** Whether `route` is a safe internal non-notifications path worth remembering. */
export function shouldRecordPreviousNotificationRoute(
  route: string | null | undefined,
): route is string {
  if (!route) return false;
  if (!route.startsWith("/") || route.startsWith("//")) return false;
  return !isNotificationsRoute(route);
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

/**
 * Target href for the header notification bell icon:
 * - On `/notifications`, returns the previously visited non-notifications route (or `/` if none).
 * - Anywhere else, returns `/notifications`.
 */
export function resolveNotificationBellHref(
  pathname: string,
  previousRoute: string | null | undefined,
): string {
  if (!isNotificationsRoute(pathname)) {
    return "/notifications";
  }
  return shouldRecordPreviousNotificationRoute(previousRoute) ? previousRoute : "/";
}

export function readStoredPreviousRoute(
  storage: RouteStorage | null | undefined,
  key: string = PREVIOUS_ROUTE_STORAGE_KEY,
  validator: (route: string | null | undefined) => route is string = shouldRecordPreviousRoute,
): string | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(key);
    return validator(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeStoredPreviousRoute(
  storage: RouteStorage | null | undefined,
  route: string,
  key: string = PREVIOUS_ROUTE_STORAGE_KEY,
  validator: (route: string | null | undefined) => route is string = shouldRecordPreviousRoute,
): void {
  if (!storage || !validator(route)) return;
  try {
    storage.setItem(key, route);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}
