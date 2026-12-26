import { test, expect } from "@playwright/test";
import {
  createFreshDeck,
  saveAndExitEditor,
  typeInEditor,
  waitForAppLoad,
} from "./e2e-helpers";

// Runs the app as if on macOS. The OS side (menus, native Cmd+c / Cmd+v) cannot
// be reproduced on other platforms, so this covers only what the page does.

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

test.describe("Cmd shortcuts on macOS", () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" });
    });
    await waitForAppLoad(page);
  });

  test("onboarding and tooltips show ⌘", async ({ page }) => {
    await expect(page.locator("code", { hasText: "⌘Enter" }).first()).toBeVisible();
    await expect(page.getByTitle("Manage Decks (⌘P)")).toBeVisible();
    await expect(page.getByTitle("Settings (⌘,)")).toBeVisible();
  });

  test("Cmd saves the editor, copies the card and opens palettes", async ({ page }) => {
    await createFreshDeck(page);
    await page.keyboard.press("Escape");
    await page.keyboard.press("o");
    await expect(page.locator(".cm-editor")).toBeVisible();
    await typeInEditor(page, "Anchor card");
    await page.keyboard.press("Meta+Enter");
    await expect(page.locator(".cm-editor")).toHaveCount(0);
    await expect(page.locator(".card-content")).toHaveText("Anchor card");

    await page.evaluate(() => navigator.clipboard.writeText("not copied yet"));
    await page.keyboard.press("Meta+c");
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("Anchor card");

    await page.keyboard.press("Meta+p");
    await expect(page.locator(".palette-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".palette-dialog")).toHaveCount(0);
  });

  test("Ctrl+Enter still saves", async ({ page }) => {
    await createFreshDeck(page);
    await page.keyboard.press("Escape");
    await page.keyboard.press("o");
    await expect(page.locator(".cm-editor")).toBeVisible();
    await typeInEditor(page, "Saved with Ctrl");
    await saveAndExitEditor(page);
    await expect(page.locator(".card-content")).toHaveText("Saved with Ctrl");
  });
});
