import { test, expect, type Page } from "@playwright/test";
import { createFreshDeck, typeInEditor, waitForAppLoad } from "./e2e-helpers";

const coachmark = (page: Page) => page.locator(".coachmark");
const step = (page: Page) => coachmark(page).locator(".progress");
const prompt = (page: Page) => page.locator("dialog.tutorial-prompt");
const focusedCard = (page: Page) => page.locator(".card.focused");

async function runCommand(page: Page, name: string) {
  await page.keyboard.press("F1");
  await page.keyboard.type(name);
  await page.keyboard.press("Enter");
}

/** Pass step 1, which takes the keys once it is on screen. */
async function leaveWelcome(page: Page) {
  await expect(page.getByRole("button", { name: "Next" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(step(page)).toHaveText("2 / 11");
}

test.describe("Tutorial on first launch", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("walks through the core track with the keyboard", async ({ page }) => {
    await page.goto("/");
    await expect(prompt(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Start tutorial" })).toBeFocused();
    await page.keyboard.press("Enter");

    // 1. Welcome: the coachmark holds the keys.
    await expect(step(page)).toHaveText("1 / 11");
    await expect(page.getByRole("button", { name: "Next" })).toBeFocused();
    await page.keyboard.press("l");
    await expect(page.locator(".column").first()).toHaveClass(/focused/);
    await page.keyboard.press("Enter");

    // 2-4. Columns and cards.
    await expect(step(page)).toHaveText("2 / 11");
    await page.keyboard.press("l");
    await expect(step(page)).toHaveText("3 / 11");
    await page.keyboard.press("j");
    await expect(step(page)).toHaveText("4 / 11");
    await page.keyboard.press("j");

    // 5-6. An empty card is dropped on Escape, which reaches the editor.
    await expect(step(page)).toHaveText("5 / 11");
    await page.keyboard.press("o");
    await expect(step(page)).toHaveText("6 / 11");
    await expect(page.locator(".cm-content")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(coachmark(page)).toContainText("Create a practice card again");
    // The card leaves the board a moment before the editor lets go of the keys.
    await expect(async () => {
      await page.keyboard.press("o");
      await expect(page.locator(".cm-content")).toBeFocused({ timeout: 1_000 });
    }).toPass();
    await typeInEditor(page, "practice");
    await page.keyboard.press("Control+Enter");

    // 7. Escape reaches the board.
    await expect(step(page)).toHaveText("7 / 11");
    await page.keyboard.press("Escape");
    await expect(step(page)).toHaveText("8 / 11");
    await expect(focusedCard(page)).toHaveCount(0);

    // 8. The step waits for Next, reached with Tab.
    await page.keyboard.press("c");
    await expect(page.locator(".column")).toHaveCount(4);
    await expect(coachmark(page)).toContainText("You made a column");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Next" })).toBeFocused();
    await page.keyboard.press("Enter");

    // 9. Focus moved to the practice card, so `dd` cannot hit a column.
    await expect(step(page)).toHaveText("9 / 11");
    await expect(focusedCard(page)).toHaveText("practice");
    const cards = page.locator(".card");
    const count = await cards.count();
    await page.keyboard.press("d");
    await page.keyboard.press("d");
    await expect(cards).toHaveCount(count - 1);
    await expect(coachmark(page)).toContainText("Undo the deletion");
    await page.keyboard.press("u");
    await expect(cards).toHaveCount(count);
    await expect(coachmark(page)).toContainText("It's back");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");

    // 10-11. The browser keeps Ctrl+Shift+P, so F1 is shown instead.
    await expect(step(page)).toHaveText("10 / 11");
    await expect(coachmark(page).locator("kbd")).toHaveText(["F1", "?"]);
    await page.keyboard.press("Backspace");
    await expect(step(page)).toHaveText("9 / 11");
    await page.keyboard.press("Enter");
    await expect(step(page)).toHaveText("10 / 11");
    await page.keyboard.press("Enter");
    await expect(step(page)).toHaveText("11 / 11");
    await page.keyboard.press("Enter");

    await expect(coachmark(page)).toHaveCount(0);
    await expect(page.locator(".column")).toHaveCount(4);
    // The board has the keys again.
    await page.keyboard.press("Escape");
    await expect(focusedCard(page)).toHaveCount(0);
  });

  test("does not come back after being skipped", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "Skip for now" }).click();
    await expect(prompt(page)).toHaveCount(0);

    await page.reload();
    await expect(page.locator(".column").first()).toBeVisible();
    await page.waitForTimeout(500);
    await expect(prompt(page)).toHaveCount(0);
  });
});

test.describe("Tutorial started by hand", () => {
  test.beforeEach(async ({ page }) => {
    await waitForAppLoad(page);
    await expect(prompt(page)).toHaveCount(0);
  });

  test("exits with confirmation and resumes where it was left", async ({ page }) => {
    await runCommand(page, "Tutorial");
    await leaveWelcome(page);
    await page.keyboard.press("l");
    await expect(step(page)).toHaveText("3 / 11");

    // Escape on the board is the board's; from the controls it asks to leave.
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog[open]")).toHaveCount(0);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    const confirm = page.getByRole("dialog", { name: "Exit tutorial" });
    await expect(confirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(step(page)).toHaveText("3 / 11");

    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(coachmark(page)).toHaveCount(0);

    await page.keyboard.press("?");
    await page.getByRole("button", { name: "Take the tutorial" }).click();
    await expect(prompt(page)).toContainText("step 3 of 11");
    await page.getByRole("button", { name: "Continue" }).click();
    await expect(step(page)).toHaveText("3 / 11");
    await page.keyboard.press("j");
    await expect(step(page)).toHaveText("4 / 11");
  });

  test("can be completed from a deck with one empty column", async ({ page }) => {
    await createFreshDeck(page);
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Start tutorial" }).click();
    await leaveWelcome(page);

    await expect(coachmark(page)).toContainText("single column");
    await page.keyboard.press("c");
    await expect(page.locator(".column")).toHaveCount(2);
    await expect(step(page)).toHaveText("2 / 11");
    await page.keyboard.press("h");

    await expect(step(page)).toHaveText("3 / 11");
    await expect(coachmark(page)).toContainText("There are no cards yet");
    await page.keyboard.press("o");
    await expect(coachmark(page)).toContainText("You are editing a card");
    await typeInEditor(page, "one");
    await page.keyboard.press("Control+Enter");
    await expect(coachmark(page)).toContainText("already on a card");
    await expect(step(page)).toHaveText("3 / 11");
    await page.keyboard.press("Escape");
    await page.keyboard.press("j");
    await expect(step(page)).toHaveText("4 / 11");
    await expect(coachmark(page)).toContainText("only card in the column");
    await page.keyboard.press("o");
    await expect(page.locator(".cm-content")).toBeFocused();
    await typeInEditor(page, "two");
    await page.keyboard.press("Control+Enter");
    await expect(coachmark(page)).toContainText("Move to the next one");
    await page.keyboard.press("k");
    await expect(step(page)).toHaveText("5 / 11");
  });

  test("follows the user to another deck", async ({ page }) => {
    await runCommand(page, "Tutorial");
    await leaveWelcome(page);

    await page.keyboard.press("Control+p");
    await page.locator(".palette-item", { hasText: "New deck" }).click();
    await expect(coachmark(page)).toContainText("This deck has no columns yet");
    await expect(step(page)).toHaveText("2 / 11");
    await expect(page.locator(".spotlight")).toHaveCount(0);
  });

  test("Tab leaves the editor for the controls and returns", async ({ page }) => {
    await runCommand(page, "Tutorial");
    await leaveWelcome(page);
    await page.keyboard.press("o");
    await expect(page.locator(".cm-content")).toBeFocused();
    await typeInEditor(page, "draft");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Skip step" })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.locator(".cm-content")).toBeFocused();
    await expect(page.locator(".cm-content")).toHaveText("draft");
  });

  test("a held Enter never reaches the board from the controls", async ({ page }) => {
    await runCommand(page, "Tutorial");
    await expect(page.getByRole("button", { name: "Next" })).toBeFocused();
    // Playwright sends repeats for every further down of a held key.
    for (let i = 0; i < 6; i++) await page.keyboard.down("Enter");
    await expect(step(page)).toHaveText("2 / 11");
    await expect(page.locator(".cm-editor")).toHaveCount(0);
    await expect(focusedCard(page)).toHaveCount(0);
    await page.keyboard.up("Enter");
    await page.keyboard.press("Enter");
    await expect(focusedCard(page)).toHaveCount(1);
  });

  test("a paste at the controls does not create a card", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.evaluate(() => navigator.clipboard.writeText("pasted text"));
    await page.keyboard.press("j");
    await expect(focusedCard(page)).toHaveCount(1);
    await runCommand(page, "Tutorial");
    await expect(page.getByRole("button", { name: "Next" })).toBeFocused();
    const count = await page.locator(".card").count();
    await page.keyboard.press("Control+v");
    await page.waitForTimeout(300);
    await expect(page.locator(".card")).toHaveCount(count);

    // The same paste on the board does.
    await page.keyboard.press("Enter");
    await expect(step(page)).toHaveText("2 / 11");
    await page.keyboard.press("Control+v");
    await expect(page.locator(".card")).toHaveCount(count + 1);
  });

  test("waits for the saved settings before it starts", async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\.wasm/, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto("/");
    await page.getByTitle("Settings (Ctrl+,)").click();
    await page.getByRole("button", { name: /tutorial/i }).click();
    await page.waitForTimeout(500);
    await expect(coachmark(page)).toHaveCount(0);
    release();
    await expect(coachmark(page)).toBeVisible();
  });

  test("asking for it again focuses the controls of the running one", async ({ page }) => {
    await runCommand(page, "Tutorial");
    await leaveWelcome(page);
    const skip = page.getByRole("button", { name: "Skip step" });
    const again = [
      () => runCommand(page, "Tutorial"),
      async () => {
        await page.keyboard.press("?");
        await page.getByRole("button", { name: "Take the tutorial" }).click();
      },
      async () => {
        await page.keyboard.press("Control+,");
        await page.getByRole("button", { name: "Start tutorial" }).click();
      },
    ];
    for (const ask of again) {
      await expect(skip).not.toBeFocused();
      await ask();
      await expect(skip).toBeFocused();
      await page.keyboard.press("Shift+Tab");
    }
  });
});
