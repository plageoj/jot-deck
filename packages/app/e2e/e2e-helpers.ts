import { expect, Page } from "@playwright/test";

// Helper to type into the focused CodeMirror editor.
// The editor opens ready for input (Insert mode when Vim is enabled), so type
// directly — pressing 'i' first would insert a literal "i".
export async function typeInEditor(page: Page, text: string) {
  await expect(page.locator(".cm-editor.cm-focused")).toBeVisible();
  await page.keyboard.type(text, { delay: 30 });
}

// Helper to save and exit editor with Ctrl+Enter
export async function saveAndExitEditor(page: Page) {
  await page.keyboard.press("Control+Enter");
  // It closes once the card is saved.
  await expect(page.locator(".cm-editor")).toHaveCount(0);
}

// Wait for the app to finish loading (WASM init + onboarding deck creation)
export async function waitForAppLoad(page: Page) {
  await page.goto("/");
  // The h1 shows the current deck name (e.g. "Getting Started" from onboarding)
  await expect(page.locator("h1")).toBeVisible();
  // On a busy machine, opening the database takes longer than any fixed wait.
  // Until the board or a message with a button is there, keys are ignored.
  await expect(page.locator(".deck, .status button").first()).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(1000);
}

// Create a fresh empty deck and ensure it has at least one column.
// Useful for tests that need a clean slate without onboarding content.
export async function createFreshDeck(page: Page) {
  // Open DeckSwitcher
  await page.keyboard.press("Control+p");
  await page.waitForTimeout(300);

  // Select the "New deck" action row
  await page.locator(".palette-item", { hasText: "New deck" }).click();

  // A new deck always starts without columns — create one
  await expect(page.locator("text=No columns in this deck")).toBeVisible();
  await page.click("text=Create Column");
  await expect(page.locator(".column")).toHaveCount(1);
}

// Helper to ensure a deck and column exist (idempotent setup)
// With onboarding deck, a deck always exists on first load.
// This creates a fresh deck for a clean test environment.
export async function ensureDeckAndColumn(page: Page) {
  await createFreshDeck(page);
}
