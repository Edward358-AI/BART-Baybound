import type { BeforeSendEvent } from "@vercel/analytics/next";

/**
 * Redacts active Train Sync share codes from analytics URLs before events are
 * sent so room codes never appear in Vercel Web Analytics path reports.
 */
export function sanitizeAnalyticsEvent(event: BeforeSendEvent): BeforeSendEvent | null {
  try {
    const parsed = new URL(event.url);
    if (/^\/sync\/[^/]+/.test(parsed.pathname)) {
      parsed.pathname = "/sync/[code]";
      parsed.search = "";
      return {
        ...event,
        url: parsed.toString(),
      };
    }
  } catch {
    // Keep non-URL strings unchanged if ever passed.
  }
  return event;
}
