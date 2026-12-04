import type { ServiceAlert, StopAlarm } from "./types";

export interface BadgingNavigator {
  setAppBadge?: (contents?: number) => Promise<void>;
  clearAppBadge?: () => Promise<void>;
}

export function computeAppBadgeCount({
  alerts,
  dismissedAlerts,
  stopAlarms,
}: {
  alerts: readonly ServiceAlert[];
  dismissedAlerts: readonly string[];
  stopAlarms: readonly StopAlarm[];
}): number {
  const unreadAlerts = alerts.filter(
    (alert) => alert.source === "gtfs-rt" && !dismissedAlerts.includes(alert.id),
  ).length;
  const firedAlarms = stopAlarms.filter((alarm) => alarm.state === "FIRED").length;
  return unreadAlerts + firedAlarms;
}

export function syncAppBadge(nav: BadgingNavigator | undefined, count: number): Promise<void> {
  if (!nav) return Promise.resolve();
  try {
    if (count > 0 && typeof nav.setAppBadge === "function") {
      return Promise.resolve(nav.setAppBadge(count)).catch(() => {});
    }
    if (count <= 0 && typeof nav.clearAppBadge === "function") {
      return Promise.resolve(nav.clearAppBadge()).catch(() => {});
    }
  } catch {
    // App badging is progressive; ignore unsupported browser contexts.
  }
  return Promise.resolve();
}
