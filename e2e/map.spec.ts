import { expect, test } from "@playwright/test";

import { preAcceptDisclaimer } from "./helpers";

test.describe("Live Map", () => {
  test("loads map UI, inspects train list controls, and renders selected station departures", async ({
    browser,
  }, testInfo) => {
    const context = await browser.newContext({
      viewport: testInfo.project.use.viewport,
      hasTouch: testInfo.project.use.hasTouch,
      isMobile: testInfo.project.use.isMobile,
      baseURL: testInfo.project.use.baseURL,
    });
    await preAcceptDisclaimer(context);
    const page = await context.newPage();

    const pageErrors: string[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    try {
      const isMobile = (testInfo.project.use.viewport?.width ?? 1280) < 768;
      const panel = page.getByRole("complementary", {
        name: isMobile ? "Train map details" : "Train map panel",
      });

      await page.goto("/map", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("region", { name: "Bay Area BART train map" })).toBeVisible();
      await expect(panel.getByText(/\d+ trains?/i).first()).toBeVisible();

      // Open train list via desktop or mobile controls and select an active train.
      if (isMobile) {
        await panel.getByRole("button", { name: "List" }).click();
      } else {
        await panel.getByRole("button", { name: "Show as list" }).click();
      }
      const list = panel.getByRole("list", { name: "Active trains" });
      await expect(list).toBeVisible();
      const firstTrain = list.getByRole("listitem").first();
      await expect(firstTrain).toBeVisible();
      await firstTrain.click();
      await expect(panel.getByRole("button", { name: "Follow train" })).toBeVisible();

      // Select a station via map query control and verify station departures sheet/panel details render.
      await page.goto("/map?station=EMBR", { waitUntil: "domcontentloaded" });
      await expect(panel.getByText("Embarcadero").first()).toBeVisible();
      await expect(panel.getByRole("link", { name: /Timetable & details/i })).toBeVisible();
      await expect(panel.getByText(/Platform \d+/).first()).toBeVisible();

      expect(pageErrors, `Uncaught pageerrors: ${pageErrors.join(" | ")}`).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
