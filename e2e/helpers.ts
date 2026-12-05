import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test";

export const DISCLAIMER_STORAGE_KEY = "tidebound.disclaimer";
export const DISCLAIMER_VERSION = "2026-12-02";

export async function preAcceptDisclaimer(context: BrowserContext): Promise<void> {
  await context.addInitScript(
    ({ key, val }) => {
      try {
        if (!window.localStorage.getItem(key)) {
          window.localStorage.setItem(key, val);
        }
      } catch {
        // Ignore restricted storage contexts.
      }
    },
    { key: DISCLAIMER_STORAGE_KEY, val: DISCLAIMER_VERSION },
  );
}

export async function dismissDisclaimerIfVisible(page: Page): Promise<void> {
  const acceptBtn = page.getByRole("button", { name: "I understand" });
  if (await acceptBtn.isVisible().catch(() => false)) {
    await acceptBtn.click();
    await expect(acceptBtn).toBeHidden();
  }
}

export async function pickStation(
  page: Page,
  scope: Page | Locator,
  pickerLabel: string,
  searchQuery: string,
  optionPattern: RegExp,
): Promise<void> {
  await scope.getByRole("combobox", { name: pickerLabel }).click();
  const searchBox = page.getByRole("combobox", {
    name: new RegExp(`^Search ${pickerLabel}$`, "i"),
  });
  await expect(searchBox).toBeVisible();
  await searchBox.fill(searchQuery);
  await page.getByRole("option", { name: optionPattern }).first().click();
}
