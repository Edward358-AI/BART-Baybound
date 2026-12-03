import { describe, expect, it } from "vitest";

import { loadConfig } from "../config";
import { getStaticData } from "../static-data";
import { InMemorySnapshotStore } from "../stores/snapshot-store";
import { BartPoller, PLANNED_ADVISORY_FEEDS } from "./bart-poller";
import { parsePlannedAdvisoriesRss } from "./parsers";
import { NoopRawFeedLogger } from "./raw-logger";

const NOW_MS = Date.parse("2026-12-03T16:00:00Z");

// Synthetic, but shaped like bart.gov's real feed: CDATA titles, a repeated item, a U+FFFD
// where an apostrophe was, BART's "MM.DD.YY" dates, an old item, and a non-bart.gov link.
const SERVICE_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel><title>bart.gov</title>
<item>
  <title><![CDATA[Single Tracking Alert: one track in the Transbay Tube on Sunday, December 6 ]]></title>
  <link>https://www.bart.gov/news/articles/2026/news20261117?rss</link>
  <description>Cut off and double&amp;amp;nbsp;escaped</description>
  <guid isPermaLink="true">https://www.bart.gov/news/articles/2026/news20261117</guid>
  <pubDate>11.17.26
</pubDate>
</item>
<item>
  <title><![CDATA[Single Tracking Alert: one track in the Transbay Tube on Sunday, December 6 ]]></title>
  <link>https://www.bart.gov/news/articles/2026/news20261117?rss</link>
  <guid isPermaLink="true">https://www.bart.gov/news/articles/2026/news20261117</guid>
  <pubDate>11.17.26</pubDate>
</item>
<item>
  <title><![CDATA[BART�s schedule will change on August 10]]></title>
  <link>https://www.bart.gov/news/articles/2026/news20260804?rss</link>
  <guid isPermaLink="true">https://www.bart.gov/news/articles/2026/news20260804</guid>
  <pubDate>08.04.26</pubDate>
</item>
<item>
  <title><![CDATA[BART�s late-night work &amp; delays]]></title>
  <link>https://www.bart.gov/news/articles/2026/news20261119?rss</link>
  <pubDate>Thu, 19 Nov 2026 10:00:00 -0800</pubDate>
</item>
<item>
  <title><![CDATA[Not a bart.gov link]]></title>
  <link>javascript:alert(1)</link>
  <pubDate>11.20.26</pubDate>
</item>
</channel></rss>`;

describe("planned advisories", () => {
  it("keeps recent bart.gov items once each, with clean titles and dates", () => {
    expect(parsePlannedAdvisoriesRss(SERVICE_RSS, "service", NOW_MS)).toEqual([
      {
        id: "https://www.bart.gov/news/articles/2026/news20261117",
        kind: "service",
        title: "Single Tracking Alert: one track in the Transbay Tube on Sunday, December 6",
        url: "https://www.bart.gov/news/articles/2026/news20261117",
        publishedDate: "2026-11-17",
      },
      {
        id: "https://www.bart.gov/news/articles/2026/news20261119",
        kind: "service",
        title: "BART’s late-night work & delays",
        url: "https://www.bart.gov/news/articles/2026/news20261119",
        publishedDate: "2026-11-19",
      },
    ]);
  });

  it("returns nothing for a feed with no items", () => {
    expect(parsePlannedAdvisoriesRss("<rss><channel></channel></rss>", "elevator", NOW_MS)).toEqual(
      [],
    );
  });

  it("polls all three feeds into the snapshot, and keeps the last list if bart.gov fails", async () => {
    let failing = false;
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (failing) return new Response("down", { status: 503 });
      if (url === PLANNED_ADVISORY_FEEDS[0]?.url) return new Response(SERVICE_RSS);
      return new Response("<rss><channel></channel></rss>");
    };
    const snapshotStore = new InMemorySnapshotStore();
    const poller = new BartPoller({
      staticData: getStaticData(),
      snapshotStore,
      rawLogger: new NoopRawFeedLogger(),
      config: loadConfig({ PORT: "4000", BART_API_KEY: "TEST" }),
      fetchFn,
      nowMs: () => NOW_MS,
    });

    expect(await poller.pollPlanned()).toBe(true);
    expect(snapshotStore.get().plannedAdvisories.map((p) => p.publishedDate)).toEqual([
      "2026-11-17",
      "2026-11-19",
    ]);

    failing = true;
    expect(await poller.pollPlanned()).toBe(false);
    expect(snapshotStore.get().plannedAdvisories).toHaveLength(2);
    expect(snapshotStore.get().lastErrors.planned?.message).toContain("HTTP 503");
  });
});
