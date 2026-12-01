import { test, expect, type Page } from "@playwright/test";
import { waitForAppLoad, createFreshDeck } from "./e2e-helpers";

// In-place column rename from the header: the key opens an input in the
// focused column's header, Enter commits through the data layer, and the rename
// is one undoable step.

async function focusedColumnName(page: Page) {
  return page.locator(".column.focused .column-name");
}

test.describe("Column rename in the header", () => {
  test.beforeEach(async ({ page }) => {
    await waitForAppLoad(page);
    await createFreshDeck(page);
    await page.keyboard.press("Escape");
    await expect(page.locator(".column.focused")).toHaveCount(1);
  });

  for (const key of ["r", "F2"]) {
    test(`${key} renames the focused column and u undoes it`, async ({ page }) => {
      const name = await focusedColumnName(page);
      const original = await name.innerText();

      await page.keyboard.press(key);
      const input = page.locator(".column.focused .column-name-input");
      await expect(input).toBeFocused();
      await input.fill("Renamed in place");
      await page.keyboard.press("Enter");

      await expect(input).toHaveCount(0);
      await expect(name).toHaveText("Renamed in place");

      await page.keyboard.press("u");
      await expect(name).toHaveText(original);
    });
  }

  test("Escape leaves the name unchanged", async ({ page }) => {
    const name = await focusedColumnName(page);
    const original = await name.innerText();

    await page.keyboard.press("r");
    const input = page.locator(".column.focused .column-name-input");
    await input.fill("Discarded");
    await page.keyboard.press("Escape");

    await expect(input).toHaveCount(0);
    await expect(name).toHaveText(original);
  });

  test("Tab edits the description, saved with the name as one undo step", async ({ page }) => {
    const name = await focusedColumnName(page);
    const original = await name.innerText();
    const description = page.locator(".column.focused .column-description");

    await page.keyboard.press("r");
    await page.locator(".column.focused .column-name-input").fill("Ideas");
    await page.keyboard.press("Tab");
    const descriptionInput = page.locator(".column.focused .column-description-input");
    await expect(descriptionInput).toBeFocused();
    await descriptionInput.fill("Raw ideas to sort later");
    await page.keyboard.press("Enter");

    await expect(name).toHaveText("Ideas");
    await expect(description).toHaveText("Raw ideas to sort later");
    // Column focus shows the description in full.
    await expect(description).toHaveClass(/expanded/);

    await page.keyboard.press("u");
    await expect(name).toHaveText(original);
    await expect(description).toHaveCount(0);
  });

  test("Escape discards both drafts", async ({ page }) => {
    const name = await focusedColumnName(page);
    const original = await name.innerText();

    await page.keyboard.press("r");
    await page.locator(".column.focused .column-name-input").fill("Discarded");
    await page.keyboard.press("Tab");
    await page.locator(".column.focused .column-description-input").fill("Also discarded");
    await page.keyboard.press("Escape");

    await expect(name).toHaveText(original);
    await expect(page.locator(".column.focused .column-description")).toHaveCount(0);
  });

  test("a description over 140 characters is not saved", async ({ page }) => {
    await page.keyboard.press("r");
    await page.keyboard.press("Tab");
    const descriptionInput = page.locator(".column.focused .column-description-input");
    // Bypass the input's maxlength to reach the backend's own check.
    await descriptionInput.evaluate((el, value) => {
      const input = el as HTMLInputElement;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, "a".repeat(141));
    await page.keyboard.press("Enter");

    await expect(descriptionInput).toHaveCount(0);
    await expect(page.locator(".column.focused .column-description")).toHaveCount(0);
  });
});
