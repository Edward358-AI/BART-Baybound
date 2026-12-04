import { describe, expect, it } from "vitest";

import { sanitizeAnalyticsEvent } from "./analytics";

describe("sanitizeAnalyticsEvent", () => {
  it("redacts Train Sync room codes from analytics URLs", () => {
    const out = sanitizeAnalyticsEvent({
      type: "pageview",
      url: "https://tidebound.org/sync/K7P4M2?foo=bar",
    });

    expect(out).toEqual({
      type: "pageview",
      url: "https://tidebound.org/sync/[code]",
    });
  });

  it("leaves non-sync URLs intact", () => {
    const out = sanitizeAnalyticsEvent({
      type: "pageview",
      url: "https://tidebound.org/plan?from=EMBR&to=DBRK",
    });

    expect(out).toEqual({
      type: "pageview",
      url: "https://tidebound.org/plan?from=EMBR&to=DBRK",
    });
  });
});
