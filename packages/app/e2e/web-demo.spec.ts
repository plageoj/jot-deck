import { test, expect } from "@playwright/test";
import { openTab } from "./database-helpers";
import { createFreshDeck } from "./e2e-helpers";

// Runs against a dev server with the demo flag (docs/009-web-demo.md).
test("the web demo saves nothing and keeps tabs apart", async ({ context }) => {
  const first = await openTab(context);
  const second = await openTab(context);
  await expect(first.locator(".demo-banner")).toBeVisible();
  await expect(first.getByText("Notes are not saved in this tab.")).toHaveCount(0);

  await first.bringToFront();
  await createFreshDeck(first);
  await expect(first.locator("h1")).toHaveText("New Deck");
  await second.reload();
  await expect(second.locator("h1")).toHaveText("Getting Started");
  // No tab takes part in an election.
  const locks = await first.evaluate(async () => (await navigator.locks.query()).held);
  expect(locks).toEqual([]);

  await first.reload();
  await expect(first.locator("h1")).toHaveText("Getting Started");
});

test.describe("on the first visit", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the web demo offers the tutorial once", async ({ context }) => {
    const first = await openTab(context);
    const prompt = first.locator("dialog.tutorial-prompt");
    await expect(prompt).toBeVisible();
    await first.getByRole("button", { name: "Skip for now" }).click();
    await first.reload();
    const second = await openTab(context);
    await second.waitForTimeout(500);
    await expect(prompt).toHaveCount(0);
    await expect(second.locator("dialog.tutorial-prompt")).toHaveCount(0);
  });
});
