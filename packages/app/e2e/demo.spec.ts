import { test, expect, type Page } from "@playwright/test";
import {
  typeInEditor,
  saveAndExitEditor,
  waitForAppLoad,
  ensureDeckAndColumn,
} from "./e2e-helpers";

/**
 * Demo E2E Test for Jot Deck
 *
 * This test showcases the main features of Jot Deck and can be used
 * to record a demo video. Run with:
 *   pnpm test:e2e:demo
 *
 * The video will be saved to test-results/
 */

const columns = (page: Page) => page.locator(".column");
const cardTexts = (page: Page, column: number) =>
  columns(page).nth(column).locator(".card").allInnerTexts();
const columnNames = (page: Page) => page.locator(".column-name").allInnerTexts();
const focusedCard = (page: Page) => page.locator(".card.focused");
const focusedColumnIndex = (page: Page) =>
  columns(page).evaluateAll((els) => els.findIndex((el) => el.classList.contains("focused")));

test.describe("Jot Deck Demo", () => {
  test.beforeEach(async ({ page }) => {
    await waitForAppLoad(page);
  });

  test("full demo walkthrough", async ({ page }) => {
    // ========================================
    // Scene 1-2: Create a fresh deck with one column
    // ========================================
    await ensureDeckAndColumn(page);

    // Ensure we're in column mode
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);

    // ========================================
    // Scene 3: Create more columns with keyboard
    // ========================================
    // Press 'c' to create columns - wait for each to appear
    await page.keyboard.press("c");
    await expect(page.locator(".column")).toHaveCount(2, { timeout: 5000 });
    await page.waitForTimeout(300);

    await page.keyboard.press("c");
    await expect(page.locator(".column")).toHaveCount(3, { timeout: 5000 });
    await page.waitForTimeout(300);

    // ========================================
    // Scene 4: Navigate between columns
    // ========================================
    // Go to first column
    await page.keyboard.press("g");
    await page.keyboard.press("1");
    await page.waitForTimeout(300);
    await expect.poll(() => focusedColumnIndex(page)).toBe(0);

    // Navigate right
    await page.keyboard.press("l");
    await page.waitForTimeout(300);
    await page.keyboard.press("l");
    await page.waitForTimeout(300);
    await expect.poll(() => focusedColumnIndex(page)).toBe(2);

    // Navigate left
    await page.keyboard.press("h");
    await page.waitForTimeout(300);
    await page.keyboard.press("h");
    await page.waitForTimeout(300);
    await expect.poll(() => focusedColumnIndex(page)).toBe(0);

    // ========================================
    // Scene 5: Create cards in first column
    // ========================================
    // Press 'o' to create a new card (enters edit mode)
    await page.keyboard.press("o");
    await page.waitForTimeout(500);

    // Type content (the editor opens ready for input)
    await typeInEditor(page, "Welcome to Jot Deck! #demo");
    await saveAndExitEditor(page);

    // Create another card
    await page.keyboard.press("o");
    await page.waitForTimeout(300);
    await typeInEditor(page, "Keyboard-first design");
    await saveAndExitEditor(page);

    // Create one more
    await page.keyboard.press("o");
    await page.waitForTimeout(300);
    await typeInEditor(page, "Vim-style navigation");
    await saveAndExitEditor(page);

    // Verify cards exist
    await expect(page.locator("text=Welcome to Jot Deck!")).toBeVisible();
    await expect(page.locator("text=Keyboard-first design")).toBeVisible();
    await expect(page.locator("text=Vim-style navigation")).toBeVisible();

    // ========================================
    // Scene 6: Navigate between cards
    // ========================================
    // Move up with 'k'
    await page.keyboard.press("k");
    await page.waitForTimeout(300);
    await page.keyboard.press("k");
    await page.waitForTimeout(300);
    await expect(focusedCard(page)).toContainText("Welcome to Jot Deck!");

    // Move down with 'j'
    await page.keyboard.press("j");
    await page.waitForTimeout(300);
    await expect(focusedCard(page)).toContainText("Keyboard-first design");

    // Jump to first with 'gg'
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    await page.waitForTimeout(300);

    await expect(focusedCard(page)).toContainText("Welcome to Jot Deck!");

    // Jump to last with 'G'
    await page.keyboard.press("Shift+G");
    await page.waitForTimeout(300);
    await expect(focusedCard(page)).toContainText("Vim-style navigation");

    // ========================================
    // Scene 7: Move to another column and add cards
    // ========================================
    await page.keyboard.press("l");
    await page.waitForTimeout(300);

    // Go to column mode (in case column is empty)
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);

    // Create card in second column
    await page.keyboard.press("o");
    await page.waitForTimeout(300);
    await typeInEditor(page, "Ideas column #ideas");
    await saveAndExitEditor(page);

    await page.keyboard.press("o");
    await page.waitForTimeout(300);
    await typeInEditor(page, "Add more features");
    await saveAndExitEditor(page);

    // ========================================
    // Scene 8: Copy and paste cards
    // ========================================
    // Go up to select a card
    await page.keyboard.press("k");
    await page.waitForTimeout(200);

    // Copy with 'yy'
    await page.keyboard.press("y");
    await page.keyboard.press("y");
    await page.waitForTimeout(300);

    // Paste below with 'p'
    await page.keyboard.press("p");
    await page.waitForTimeout(500);
    await expect(columns(page).nth(1).locator(".card")).toHaveCount(3);

    // ========================================
    // Scene 9: Delete and undo
    // ========================================
    // Delete with 'dd'
    await page.keyboard.press("d");
    await page.keyboard.press("d");
    await page.waitForTimeout(500);

    await expect(columns(page).nth(1).locator(".card")).toHaveCount(2);

    // Undo with 'u'
    await page.keyboard.press("u");
    await page.waitForTimeout(500);
    await expect(columns(page).nth(1).locator(".card")).toHaveCount(3);

    // ========================================
    // Scene 10: Reorder cards
    // ========================================
    // The first two cards are copies of each other, so swapping them would not
    // show in the texts. Reorder the last card, whose text is unique.
    await page.keyboard.press("Shift+G");
    await expect(focusedCard(page)).toContainText("Add more features");

    const orderBeforeReorder = await cardTexts(page, 1);
    const reordered = (await focusedCard(page).innerText()).trim();
    const reorderedIndex = orderBeforeReorder.findIndex((t) => t.trim() === reordered);
    expect(reorderedIndex).toBeGreaterThan(0);

    // Move card up with 'K'
    await page.keyboard.press("Shift+K");
    await page.waitForTimeout(400);
    await expect
      .poll(async () => (await cardTexts(page, 1)).findIndex((t) => t.trim() === reordered))
      .toBe(reorderedIndex - 1);

    // Move card down with 'J'
    await page.keyboard.press("Shift+J");
    await page.waitForTimeout(400);
    await expect.poll(() => cardTexts(page, 1)).toEqual(orderBeforeReorder);

    // ========================================
    // Scene 11: Move cards between columns
    // ========================================
    // Move card left with 'H'
    await page.keyboard.press("Shift+H");
    await page.waitForTimeout(500);
    await expect(columns(page).nth(0).locator(".card")).toHaveCount(4);
    await expect(columns(page).nth(1).locator(".card")).toHaveCount(2);

    // Move card right with 'L'
    await page.keyboard.press("Shift+L");
    await page.waitForTimeout(500);
    await expect(columns(page).nth(0).locator(".card")).toHaveCount(3);
    await expect(columns(page).nth(1).locator(".card")).toHaveCount(3);

    // ========================================
    // Scene 12: Score/favorite cards
    // ========================================
    await page.keyboard.press("f");
    await page.waitForTimeout(300);
    await page.keyboard.press("f");
    await page.waitForTimeout(300);
    await expect(focusedCard(page).locator(".card-score")).toHaveText("2");

    // ========================================
    // Scene 13: Jump to columns by number
    // ========================================
    await page.keyboard.press("g");
    await page.keyboard.press("1");
    await page.waitForTimeout(400);
    await expect.poll(() => focusedColumnIndex(page)).toBe(0);

    await page.keyboard.press("g");
    await page.keyboard.press("3");
    await page.waitForTimeout(400);
    await expect.poll(() => focusedColumnIndex(page)).toBe(2);

    // ========================================
    // Scene 14: Column reordering (in column mode)
    // ========================================
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);

    // Column 3 is focused: move it left with 'H', then back with 'L'
    const namesBefore = await columnNames(page);
    await page.keyboard.press("Shift+H");
    await page.waitForTimeout(400);
    await expect
      .poll(() => columnNames(page))
      .toEqual([namesBefore[0], namesBefore[2], namesBefore[1]]);
    await page.keyboard.press("Shift+L");
    await page.waitForTimeout(400);
    await expect.poll(() => columnNames(page)).toEqual(namesBefore);

    // ========================================
    // Scene 15: Final overview
    // ========================================
    await page.keyboard.press("g");
    await page.keyboard.press("1");
    await page.waitForTimeout(500);

    // End with a pause
    await page.waitForTimeout(2000);
  });
});

test.describe("Feature Highlights", () => {
  test.beforeEach(async ({ page }) => {
    await waitForAppLoad(page);
    await ensureDeckAndColumn(page);
  });

  test("keyboard navigation demo", async ({ page }) => {
    // Create multiple columns
    await page.keyboard.press("Escape");
    await page.keyboard.press("c");
    await page.waitForTimeout(300);
    await page.keyboard.press("c");
    await page.waitForTimeout(300);

    // Add cards to first column
    await page.keyboard.press("g");
    await page.keyboard.press("1");
    await page.waitForTimeout(200);

    await page.keyboard.press("o");
    await page.waitForTimeout(200);
    await typeInEditor(page, "Card A1");
    await saveAndExitEditor(page);

    await page.keyboard.press("o");
    await page.waitForTimeout(200);
    await typeInEditor(page, "Card A2");
    await saveAndExitEditor(page);

    await expect(columns(page).nth(0).locator(".card")).toHaveCount(2);
    await expect(focusedCard(page)).toContainText("Card A2");

    // Navigate with h/j/k/l
    await page.keyboard.press("k");
    await page.waitForTimeout(300);
    await expect(focusedCard(page)).toContainText("Card A1");
    await page.keyboard.press("j");
    await page.waitForTimeout(300);
    await expect(focusedCard(page)).toContainText("Card A2");
    await page.keyboard.press("l");
    await page.waitForTimeout(300);
    await expect.poll(() => focusedColumnIndex(page)).toBe(1);
    await page.keyboard.press("h");
    await page.waitForTimeout(300);
    await expect.poll(() => focusedColumnIndex(page)).toBe(0);

    // Jump with g+number
    await page.keyboard.press("g");
    await page.keyboard.press("3");
    await page.waitForTimeout(500);
    await expect.poll(() => focusedColumnIndex(page)).toBe(2);
  });
});
