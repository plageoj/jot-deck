import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import {
  callDatabase,
  loseChangeMessages,
  openTab,
  patchWorker,
  setVisibility,
} from "./database-helpers";
import { createFreshDeck, saveAndExitEditor, typeInEditor } from "./e2e-helpers";

// Changes made in one tab as they show up in another (docs/010-web-app.md).

const cards = (page: Page, column = 0) =>
  page.locator(".column").nth(column).locator(".card");
const focusedCard = (page: Page) => page.locator(".card.focused");
const notice = (page: Page) => page.getByRole("alert");

async function press(page: Page, ...keys: string[]) {
  await page.bringToFront();
  for (const key of keys) await page.keyboard.press(key);
}

/** From column focus, where a tab starts. A click would open the editor. */
async function focusCard(page: Page, index: number) {
  await press(page, ...Array.from({ length: index + 1 }, () => "j"));
  await expect(cards(page).nth(index)).toHaveClass(/focused/);
}

/** A deck with the columns "A" and "B" and three cards in the first, open in
 * two tabs, with a third one that shows when a change has reached the tabs. The
 * tab that `callDatabase` writes from does not show it: the change is its own. */
async function openTwoTabs(context: BrowserContext) {
  const mine = await openTab(context);
  const deck = await callDatabase(mine, "createDeck", { name: "Shared" });
  const ids: Record<string, string> = {};
  for (const name of ["A", "B"]) {
    const column = await callDatabase(mine, "createColumn", { deck_id: deck.id, name });
    ids[name] = column.id;
  }
  for (const content of ["one", "two", "three"]) {
    const card = await callDatabase(mine, "createCard", { column_id: ids.A, content });
    ids[content] = card.id;
  }
  await mine.evaluate((id) => localStorage.setItem("jot-deck:last-deck-id", id), deck.id);
  await mine.reload();
  const theirs = await openTab(context);
  const watcher = await openTab(context);
  for (const page of [mine, theirs, watcher]) {
    await expect(page.locator("h1")).toHaveText("Shared");
    await expect(cards(page)).toHaveText(["one", "two", "three"]);
  }
  return { mine, theirs, watcher, deck, ids };
}

test("shows additions, edits, moves and deletions of the other tab", async ({ context }) => {
  const { mine, theirs } = await openTwoTabs(context);
  await focusCard(theirs, 1);
  await press(theirs, "o");
  await typeInEditor(theirs, "new");
  await saveAndExitEditor(theirs);
  await expect(cards(mine)).toHaveText(["one", "two", "new", "three"]);

  await press(theirs, "a");
  await typeInEditor(theirs, "er");
  await saveAndExitEditor(theirs);
  await expect(cards(mine)).toHaveText(["one", "two", "newer", "three"]);

  await press(theirs, "L");
  await expect(cards(mine, 1)).toHaveText(["newer"]);
  await press(theirs, "d", "d");
  await expect(cards(mine, 1)).toHaveCount(0);

  await theirs.getByRole("button", { name: "New Column" }).click();
  await expect(mine.locator(".column")).toHaveCount(3);

  // And in the other direction.
  await focusCard(mine, 0);
  await press(mine, "d", "d");
  await expect(cards(theirs)).toHaveText(["two", "three"]);
});

test("keeps focus on the card, so that dd deletes the right one", async ({ context }) => {
  const { mine, theirs, watcher, ids } = await openTwoTabs(context);
  await focusCard(mine, 1);
  await expect(focusedCard(mine)).toHaveText("two");

  await callDatabase(theirs, "createCard", { column_id: ids.A, content: "zero", position: 0 });
  await callDatabase(theirs, "moveColumn", ids.A, 1);
  await expect(cards(mine, 1)).toHaveText(["zero", "one", "two", "three"]);
  await expect(focusedCard(mine)).toHaveText("two");
  await press(mine, "d", "d");
  await expect(cards(mine, 1)).toHaveText(["zero", "one", "three"]);
  await expect(cards(watcher, 1)).toHaveText(["zero", "one", "three"]);

  // Its neighbour takes over when the card itself is deleted.
  await expect(focusedCard(mine)).toHaveText("three");
  await callDatabase(theirs, "deleteCard", ids.three);
  await expect(cards(mine, 1)).toHaveText(["zero", "one"]);
  await expect(focusedCard(mine)).toHaveText("one");
});

test("confirms the deletion of the column it names, or of none", async ({ context }) => {
  const { mine, theirs, ids } = await openTwoTabs(context);
  const dialog = mine.locator(".confirm-dialog");
  const askToDeleteFocusedColumn = async () => {
    await press(mine, "Control+Shift+P");
    await mine.keyboard.type("Delete Column");
    await mine.keyboard.press("Enter");
  };
  const names = async () =>
    (await callDatabase(mine, "getDeckSnapshot", (await callDatabase(mine, "getAllDecks"))[0].id))
      .columns.map(({ name }) => name);

  await askToDeleteFocusedColumn();
  await expect(dialog).toContainText('Delete "A"?');
  await callDatabase(theirs, "moveColumn", ids.A, 1);
  await expect(cards(mine, 1)).toHaveCount(3);
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(mine.locator(".column")).toHaveCount(1);
  expect(await names()).toEqual(["B"]);

  await askToDeleteFocusedColumn();
  await expect(dialog).toContainText('Delete "B"?');
  await callDatabase(theirs, "deleteColumn", ids.B);
  await expect(dialog).toHaveCount(0);
});

test("leaves an open editor alone and catches up when it closes", async ({ context }) => {
  const { mine, theirs, watcher, ids } = await openTwoTabs(context);
  await focusCard(mine, 1);
  await press(mine, "a");
  await typeInEditor(mine, " mine");

  await focusCard(theirs, 1);
  await press(theirs, "i");
  await expect(notice(theirs)).toContainText("Card is locked");
  await expect(theirs.locator(".cm-editor")).toHaveCount(0);

  // Moves the card that is being edited, too.
  await callDatabase(theirs, "createCard", { column_id: ids.A, content: "zero", position: 0 });
  await callDatabase(theirs, "moveCardToColumn", ids.two, ids.B);
  await expect(cards(watcher, 1)).toHaveText(["two"]);
  await press(mine);
  await typeInEditor(mine, " still");
  await expect(cards(mine)).toHaveCount(3);
  await expect(mine.locator(".cm-content")).toHaveText("two mine still");

  await saveAndExitEditor(mine);
  await expect(cards(mine)).toHaveText(["zero", "one", "three"]);
  await expect(focusedCard(mine)).toHaveText("two mine still");
  await expect(cards(theirs, 1)).toHaveText(["two mine still"]);
  await expect(notice(mine)).toHaveCount(0);
});

test("leaves a column rename alone", async ({ context }) => {
  const { mine, theirs, watcher, ids } = await openTwoTabs(context);
  await press(mine, "r");
  await expect(mine.getByLabel("Column name")).toBeFocused();
  await callDatabase(theirs, "moveColumn", ids.A, 1);
  await expect(watcher.locator(".column-name")).toHaveText(["B", "A"]);
  await press(mine);
  await mine.keyboard.type("Renamed");
  await expect(mine.getByLabel("Column name")).toHaveValue("Renamed");
  await press(mine, "Enter");
  for (const page of [mine, watcher]) {
    await expect(page.locator(".column-name")).toHaveText(["B", "Renamed"]);
  }
});

test("shows a new deck name, and leaves a deleted deck", async ({ context }) => {
  const { mine, theirs, deck } = await openTwoTabs(context);
  await focusCard(mine, 1);
  await callDatabase(theirs, "updateDeck", deck.id, "Renamed");
  await expect(mine.locator("h1")).toHaveText("Renamed");
  await expect(mine).toHaveTitle("Renamed - Jot Deck");
  await expect(focusedCard(mine)).toHaveText("two");

  await createFreshDeck(theirs);
  await callDatabase(theirs, "deleteDeck", deck.id);
  await expect(notice(mine)).toContainText('The deck "Renamed" was deleted outside this window.');
  await expect(mine.locator("h1")).toHaveText("New Deck");
  await press(mine, "Control+p");
  await expect(mine.locator(".palette-item", { hasText: "Getting Started" })).toBeVisible();
  await expect(mine.locator(".palette-item", { hasText: "Renamed" })).toHaveCount(0);
});

test("keeps different settings changed in two tabs", async ({ context }) => {
  const { mine, theirs } = await openTwoTabs(context);
  for (const page of [mine, theirs]) await press(page, "Control+,");
  // At the same time: neither has heard of the other's change.
  await Promise.all([
    mine.getByLabel("Vim mode (CodeMirror)").check(),
    theirs.getByRole("radio", { name: "Light" }).click(),
  ]);
  for (const page of [mine, theirs]) {
    await expect(page.getByLabel("Vim mode (CodeMirror)")).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  }
  await mine.reload();
  await expect(mine.locator("html")).toHaveAttribute("data-theme", "light");
  await press(mine, "Control+,");
  await expect(mine.getByLabel("Vim mode (CodeMirror)")).toBeChecked();
});

test("the tutorial counts only what is done in its own tab", async ({ context }) => {
  const { mine, theirs, watcher, ids } = await openTwoTabs(context);
  const coachmark = mine.locator(".coachmark");
  const step = coachmark.locator(".progress");
  await press(mine, "F1");
  await mine.keyboard.type("Tutorial");
  await mine.keyboard.press("Enter");
  await expect(mine.getByRole("button", { name: "Next" })).toBeFocused();
  await press(mine, "Enter");
  await expect(step).toHaveText("2 / 11");

  // Focus goes to the neighbour, which is not a move of the user.
  await callDatabase(theirs, "deleteColumn", ids.A);
  await expect(mine.locator(".column-name")).toHaveText(["B"]);
  await expect(mine.locator(".column")).toHaveClass(/focused/);
  await callDatabase(theirs, "restoreColumn", ids.A);
  await expect(mine.locator(".column-name")).toHaveText(["B", "A"]);
  await expect(step).toHaveText("2 / 11");
  await press(mine, "l");
  await expect(step).toHaveText("3 / 11");

  // Progress saved here does not disturb the settings of the others.
  await press(theirs, "Control+,");
  await theirs.getByRole("radio", { name: "Light" }).click();
  await expect(mine.locator("html")).toHaveAttribute("data-theme", "light");
  await press(mine, "j");
  await expect(step).toHaveText("4 / 11");
  await mine.reload();
  await expect(mine.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(watcher.locator(".coachmark")).toHaveCount(0);
});

test("catches up on resuming after messages were lost", async ({ context }) => {
  await patchWorker(context, loseChangeMessages.patch);
  const { mine, theirs, watcher, ids } = await openTwoTabs(context);
  await setVisibility(mine, "hidden");
  await loseChangeMessages.set(mine, true);
  await callDatabase(theirs, "createCard", { column_id: ids.A, content: "missed" });
  await expect(cards(watcher)).toHaveCount(4);
  await loseChangeMessages.set(mine, false);
  await expect(cards(mine)).toHaveCount(3);

  await setVisibility(mine, "visible");
  await expect(cards(mine)).toHaveText(["one", "two", "three", "missed"]);
});

test("catches up after the leading tab closed", async ({ context }) => {
  const leader = await openTab(context);
  const { mine, theirs, ids } = await openTwoTabs(context);
  await leader.close();
  await callDatabase(theirs, "createCard", { column_id: ids.A, content: "after" });
  await expect(cards(mine)).toHaveText(["one", "two", "three", "after"]);
});

test("tabs with a database in memory stay on their own", async ({ context }) => {
  const [first, second] = [
    await openTab(context, "/?db=memory"),
    await openTab(context, "/?db=memory"),
  ];
  await createFreshDeck(first);
  await expect(first.locator("h1")).toHaveText("New Deck");
  await press(second, "Control+p");
  await expect(second.locator(".palette-item", { hasText: "New deck" })).toHaveCount(1);
  await expect(second.locator(".palette-item", { hasText: /New Deck/ })).toHaveCount(0);
});
