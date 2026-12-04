import { describe, expect, it } from "vitest";

import { buildPageMetadata, serializeJsonLd } from "./seo";

describe("seo helpers", () => {
  it("builds full OpenGraph, Twitter, and canonical metadata for subpages", () => {
    const meta = buildPageMetadata({
      title: "Departures",
      description: "Live platform-grouped BART departures for your saved stations.",
      path: "/departures",
    });

    expect(meta.title).toBe("Departures");
    expect(meta.alternates).toEqual({ canonical: "/departures" });
    expect(meta.openGraph).toMatchObject({
      type: "website",
      siteName: "Tidebound",
      url: "/departures",
      title: "Departures | Tidebound",
      description: "Live platform-grouped BART departures for your saved stations.",
    });
    expect(meta.twitter).toMatchObject({
      card: "summary_large_image",
      title: "Departures | Tidebound",
    });
    expect(meta.robots).toBeUndefined();
  });

  it("supports absoluteTitle and noIndex for root and ephemeral sync rooms", () => {
    const rootMeta = buildPageMetadata({
      title: "Tidebound",
      description: "Ride smarter with Tidebound.",
      path: "/",
      absoluteTitle: true,
    });
    expect(rootMeta.title).toEqual({ absolute: "Tidebound" });
    expect(rootMeta.openGraph?.title).toBe("Tidebound");

    const syncMeta = buildPageMetadata({
      title: "Join my Tidebound sync",
      description: "Code K7P 4M2.",
      path: "/sync/K7P4M2",
      noIndex: true,
    });
    expect(syncMeta.robots).toEqual({ index: false, follow: false });
  });

  it("escapes < in serialized JSON-LD", () => {
    expect(serializeJsonLd({ name: "<script>" })).toBe('{"name":"\\u003cscript>"}');
  });
});
