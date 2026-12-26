import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { callDatabase, hang, openTab } from "./database-helpers";
import { typeInEditor } from "./e2e-helpers";

// `/d/<deck-id>` URLs and the browser history (docs/010-web-app.md).

const heading = (page: Page) => page.locator("h1");
const cards = (page: Page) => page.locator(".card");
const focusedCard = (page: Page) => page.locator(".card.focused");
const notice = (page: Page) => page.getByRole("alert");
const editor = (page: Page) => page.locator(".cm-content");
const historyLength = (page: Page) => page.evaluate(() => history.length);

type DeckIds = Record<"One" | "Two" | "Three", string>;

/** Decks with a column and three cards each, next to the "Getting Started" one,
 * created from a tab that stays on that one. */
async function createDecks(context: BrowserContext): Promise<{ other: Page; ids: DeckIds }> {
  const other = await openTab(context);
  const ids: Record<string, string> = {};
  for (const name of ["One", "Two", "Three"]) {
    const deck = await callDatabase(other, "createDeck", { name });
    const column = await callDatabase(other, "createColumn", { deck_id: deck.id, name: "Column" });
    for (const n of [1, 2, 3]) {
      await callDatabase(other, "createCard", { column_id: column.id, content: `${name} ${n}` });
    }
    ids[name] = deck.id;
  }
  return { other, ids: ids as DeckIds };
}

async function expectDeck(page: Page, name: keyof DeckIds, ids: DeckIds) {
  await expect(page).toHaveURL(`/d/${ids[name]}`);
  await expect(heading(page)).toHaveText(name);
  await expect(cards(page).first()).toContainText(`${name} 1`);
}

async function switchDeck(page: Page, name: string) {
  await page.bringToFront();
  await page.keyboard.press("Control+p");
  await page.locator(".palette-item", { hasText: name }).click();
  await expect(heading(page)).toHaveText(name);
}

/** On deck "Two", with "One" before it in the history. */
async function openTwoDecks(context: BrowserContext) {
  const { other, ids } = await createDecks(context);
  const page = await openTab(context, `/d/${ids.One}`);
  await switchDeck(page, "Two");
  await expectDeck(page, "Two", ids);
  return { page, other, ids };
}

async function editFirstCard(page: Page, text: string) {
  await page.bringToFront();
  await expect(cards(page).first()).toBeVisible();
  // The deck may have come back with a card focused already.
  await page.keyboard.press("Escape");
  await page.keyboard.press("j");
  await expect(cards(page).first()).toHaveClass(/focused/);
  await page.keyboard.press("a");
  await typeInEditor(page, text);
}

async function discardEdit(page: Page) {
  // Just after typing, the first one only cancels the search for completions.
  await expect(async () => {
    if (await editor(page).isVisible()) await editor(page).press("Escape");
    await expect(editor(page)).toHaveCount(0, { timeout: 500 });
  }).toPass();
}

test("opens the deck of a URL, also after a reload", async ({ context }) => {
  const { ids } = await createDecks(context);
  const page = await openTab(context, `/d/${ids.Two}`);
  await expectDeck(page, "Two", ids);
  await page.reload();
  await expectDeck(page, "Two", ids);
  await expect(notice(page)).toHaveCount(0);
});

test("sends / to the deck opened last, without an entry", async ({ context }) => {
  const { ids } = await createDecks(context);
  await openTab(context, `/d/${ids.Two}`);
  const page = await context.newPage();
  await page.goto("/favicon.png");
  const length = await historyLength(page);
  await page.goto("/");
  await expectDeck(page, "Two", ids);
  expect(await historyLength(page)).toBe(length + 1);
  await page.goBack();
  await expect(page).toHaveURL("/favicon.png");
});

test("goes back and forward between decks", async ({ context }) => {
  const { ids } = await createDecks(context);
  const page = await openTab(context, `/d/${ids.One}`);
  await switchDeck(page, "Two");
  await switchDeck(page, "Three");
  await page.keyboard.press("Control+p");
  await page.locator(".palette-item", { hasText: "New deck" }).click();
  await expect(heading(page)).toHaveText("New Deck");
  await expect(page).not.toHaveURL(`/d/${ids.Three}`);

  await page.goBack();
  await expectDeck(page, "Three", ids);
  await page.goBack();
  await expectDeck(page, "Two", ids);
  // The entries and their order outlive a reload.
  await page.reload();
  await expectDeck(page, "Two", ids);
  await page.goBack();
  await expectDeck(page, "One", ids);
  await page.goForward();
  await page.goForward();
  await expectDeck(page, "Three", ids);

  // Without waiting for the decks to load.
  await page.evaluate(() => {
    history.back();
    history.back();
    history.forward();
    history.back();
  });
  await expectDeck(page, "One", ids);
  await expect(notice(page)).toHaveCount(0);
});

test("restores focus and forgets the undo history", async ({ context }) => {
  const { page, ids } = await openTwoDecks(context);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(focusedCard(page)).toContainText("Two 2");
  await page.keyboard.press("+");
  await page.keyboard.press("Shift+ArrowUp");
  await expect(cards(page).first()).toContainText("Two 2");
  await page.goBack();
  await expectDeck(page, "One", ids);
  await page.goForward();
  await expect(focusedCard(page)).toContainText("Two 2");
  await page.keyboard.press("u");
  // Had it an effect, this would come after it.
  await page.keyboard.press("j");
  await expect(focusedCard(page)).toContainText("Two 1");
  await expect(cards(page).first()).toContainText("Two 2");
});

test("goes back with Alt+Left instead of moving focus", async ({ context }) => {
  const { page, ids } = await openTwoDecks(context);
  // Playwright's browsers do not act on it, so check that the app leaves the key alone.
  const isPrevented = await page.evaluate(() => {
    const event = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    return !document.body.dispatchEvent(event);
  });
  expect(isPrevented).toBe(false);
  await page.goBack();
  await expectDeck(page, "One", ids);
});

test("replaces the URL of an unknown deck and tells so", async ({ context }) => {
  await createDecks(context);
  const page = await openTab(context, "/d/01UNKNOWN");
  await expect(notice(page)).toContainText("The deck at this address was not found.");
  await expect(page).not.toHaveURL("/d/01UNKNOWN");
  await expect(page).toHaveURL(/\/d\/\w{26}$/);
  expect(await historyLength(page)).toBe(2);
});

test("replaces the URL of a deck deleted here", async ({ context }) => {
  const { page, ids } = await openTwoDecks(context);
  const length = await historyLength(page);
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Delete deck");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(heading(page)).not.toHaveText("Two");
  await expect(page).not.toHaveURL(`/d/${ids.Two}`);
  expect(await historyLength(page)).toBe(length);
  await page.goBack();
  await expectDeck(page, "One", ids);
});

test("skips a deck in the history that another tab deleted", async ({ context }) => {
  const { page, other, ids } = await openTwoDecks(context);
  await callDatabase(other, "deleteDeck", ids.One);
  // Shows that the change has arrived.
  await callDatabase(other, "updateDeck", ids.Two, "Renamed");
  await expect(heading(page)).toHaveText("Renamed");
  await page.goBack();
  await expect(notice(page)).toContainText('was not found. Now showing "Renamed".');
  await expect(page).toHaveURL(`/d/${ids.Two}`);
  await expect(cards(page)).toHaveCount(3);

  await callDatabase(other, "deleteDeck", ids.Two);
  await expect(notice(page)).toContainText('The deck "Renamed" was deleted outside this window.');
  await expect(page).not.toHaveURL(`/d/${ids.Two}`);
});

test("saves an open editor before going back", async ({ context }) => {
  const { page, ids } = await openTwoDecks(context);
  await editFirstCard(page, " edited");
  await page.goBack();
  await expectDeck(page, "One", ids);
  await page.goForward();
  await expect(cards(page).first()).toHaveText("Two 1 edited");
  await expect(page.locator(".cm-editor")).toHaveCount(0);
});

test("stays on the deck if the edit cannot be saved", async ({ context }) => {
  const { page, other, ids } = await openTwoDecks(context);
  await editFirstCard(page, " edited");
  const [column] = await callDatabase(other, "getColumnsByDeck", ids.Two);
  const [card] = await callDatabase(other, "getCardsByColumn", column.id);
  await callDatabase(other, "deleteCard", card.id);

  // Leaves the deck and returns to it, so do not wait for a navigation.
  await page.evaluate(() => history.back());
  await expect(notice(page)).toContainText("The card was deleted while you were editing it.");
  await expect(page).toHaveURL(`/d/${ids.Two}`);
  await expect(heading(page)).toHaveText("Two");
  await expect(editor(page)).toHaveText("Two 1 edited");

  await discardEdit(page);
  await page.goBack();
  await expectDeck(page, "One", ids);
  await page.goForward();
  await expect(heading(page)).toHaveText("Two");
});

test("returns to the right entry after a reload, too", async ({ context }) => {
  const { page, other, ids } = await openTwoDecks(context);
  await switchDeck(page, "Three");
  await page.reload();
  await expectDeck(page, "Three", ids);
  await editFirstCard(page, " edited");
  const [column] = await callDatabase(other, "getColumnsByDeck", ids.Three);
  const [card] = await callDatabase(other, "getCardsByColumn", column.id);
  await callDatabase(other, "deleteCard", card.id);
  await page.evaluate(() => history.go(-2));
  await expect(notice(page)).toContainText("The card was deleted");
  await expect(page).toHaveURL(`/d/${ids.Three}`);
  await discardEdit(page);
  await page.goBack();
  await expectDeck(page, "Two", ids);
});

test("waits for a save that is held up, then goes back", async ({ context }) => {
  const { page, other, ids } = await openTwoDecks(context);
  await editFirstCard(page, " edited");
  // It was opened first, so it has the database open.
  await hang(other);
  await page.evaluate(() => history.back());
  await expect(notice(page)).toContainText("Saving is paused.");
  await expect(editor(page)).toHaveText("Two 1 edited");
  await other.close();
  await expectDeck(page, "One", ids);
  await page.goForward();
  await expect(cards(page).first()).toHaveText("Two 1 edited");
});

test("saves a column rename before going back", async ({ context }) => {
  const { page, ids } = await openTwoDecks(context);
  await page.keyboard.press("r");
  await page.getByLabel("Column name").fill("Renamed");
  await page.goBack();
  await expectDeck(page, "One", ids);
  await page.goForward();
  await expect(page.locator(".column-name")).toHaveText("Renamed");
});

test("keeps a column rename open if it cannot be saved", async ({ context }) => {
  const { page, other, ids } = await openTwoDecks(context);
  await page.keyboard.press("r");
  await page.getByLabel("Column name").fill("Renamed");
  await callDatabase(other, "deleteDeck", ids.Two);
  await page.evaluate(() => history.back());
  await expect(notice(page)).toContainText("Failed to update column");
  await expect(page).toHaveURL(`/d/${ids.Two}`);
  await expect(page.getByLabel("Column name")).toHaveValue("Renamed");
});

test("waits for a column rename confirmed just before going back", async ({ context }) => {
  const { page, ids } = await openTwoDecks(context);
  await page.evaluate(async () => {
    const path = "/src/lib/db/index.ts";
    const { getDatabase } = await import(/* @vite-ignore */ path);
    const failRename = new Promise((_, reject) => {
      Object.assign(window, { failRename: () => reject(new Error("offline")) });
    });
    (await getDatabase()).updateColumn = () => failRename;
  });
  await page.keyboard.press("r");
  await page.getByLabel("Column name").fill("Renamed");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Column name")).toHaveCount(0);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(`/d/${ids.One}`);
  await expect(heading(page)).toHaveText("Two");
  await page.evaluate(() => (window as unknown as { failRename: () => void }).failRename());
  await expect(notice(page)).toContainText("Failed to update column");
  await expect(page).toHaveURL(`/d/${ids.Two}`);
  await expect(page.getByLabel("Column name")).toHaveValue("Renamed");
});

test("closes palettes and dialogs of the deck it leaves", async ({ context }) => {
  const { page, ids } = await openTwoDecks(context);
  await page.keyboard.press("Control+p");
  await expect(page.locator(".palette-item").first()).toBeVisible();
  await page.goBack();
  await expectDeck(page, "One", ids);
  await expect(page.locator(".palette-item")).toHaveCount(0);
  // The board has the keys again.
  await page.keyboard.press("j");
  await expect(focusedCard(page)).toContainText("One 1");

  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Delete deck");
  await page.keyboard.press("Enter");
  await expect(page.getByText('Delete "One"?')).toBeVisible();
  await page.goForward();
  await expectDeck(page, "Two", ids);
  await expect(page.getByText('Delete "One"?')).toHaveCount(0);
});

test("the tutorial goes on after going back, and counts nothing by itself", async ({
  context,
}) => {
  const { ids } = await createDecks(context);
  const page = await openTab(context, `/d/${ids.One}`);
  const step = page.locator(".coachmark .progress");
  await page.keyboard.press("j");
  await expect(focusedCard(page)).toContainText("One 1");
  await switchDeck(page, "Two");
  await expectDeck(page, "Two", ids);
  await page.keyboard.press("F1");
  await page.keyboard.type("Tutorial");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Next" })).toBeFocused();
  // Step 3 asks to enter the cards.
  await page.keyboard.press("Enter");
  await expect(step).toHaveText("2 / 11");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Skip step" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(step).toHaveText("3 / 11");

  // Going back restores card focus there.
  await page.goBack();
  await expectDeck(page, "One", ids);
  await expect(focusedCard(page)).toContainText("One 1");
  await expect(page.locator(".coachmark")).toContainText("already on a card");
  await expect(step).toHaveText("3 / 11");
  await page.keyboard.press("Escape");
  await page.keyboard.press("j");
  await expect(step).toHaveText("4 / 11");
});

test.describe("on the very first launch", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the tutorial is offered once, whatever the URL", async ({ context }) => {
    const page = await openTab(context, "/d/01UNKNOWN");
    const offer = (page: Page) => page.locator("dialog.tutorial-prompt");
    await expect(offer(page)).toBeVisible();
    await expect(page).toHaveURL(/\/d\/\w{26}$/);

    // Nor in a tab opened meanwhile.
    const deck = await callDatabase(page, "createDeck", { name: "Other" });
    await callDatabase(page, "createColumn", { deck_id: deck.id, name: "Column" });
    const other = await openTab(context, `/d/${deck.id}`);
    await expect(heading(other)).toHaveText("Other");
    await other.waitForTimeout(500);
    await expect(offer(other)).toHaveCount(0);

    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.goto("/");
    await expect(page.locator(".column").first()).toBeVisible();
    await page.waitForTimeout(500);
    await expect(offer(page)).toHaveCount(0);
  });
});

test("two tabs keep their own deck and focus across a reload", async ({ context }) => {
  const { ids } = await createDecks(context);
  const tabs = [
    { page: await openTab(context, `/d/${ids.One}`), deck: "One", card: 1 },
    { page: await openTab(context, `/d/${ids.Two}`), deck: "Two", card: 3 },
    { page: await openTab(context, `/d/${ids.Two}`), deck: "Two", card: 2 },
  ] as const;
  for (const { page, deck, card } of tabs) {
    await page.bringToFront();
    for (let i = 0; i < card; i++) await page.keyboard.press("j");
    await expect(focusedCard(page)).toContainText(`${deck} ${card}`);
  }
  for (const { page, deck, card } of tabs) {
    await page.reload();
    await expectDeck(page, deck, ids);
    await expect(focusedCard(page)).toContainText(`${deck} ${card}`);
  }
});

test("a database in memory stays one after a switch and a reload", async ({ context }) => {
  const page = await openTab(context, "/?db=memory");
  await expect(page).toHaveURL(/\/d\/\w{26}\?db=memory$/);
  const url = page.url();
  await page.reload();
  await expect(heading(page)).toHaveText("Getting Started");
  await expect(page).not.toHaveURL(url);
  await expect(page).toHaveURL(/\/d\/\w{26}\?db=memory$/);
  await expect(notice(page)).toHaveCount(0);
});

/** Ways to another deck, usable while a card is being edited. */
const switches = {
  "picking a deck": async (page: Page) => {
    await page.getByRole("button", { name: "Manage Decks" }).click();
    await page.locator(".palette-item", { hasText: "One" }).click();
  },
  "adding a deck": async (page: Page) => {
    await page.getByRole("button", { name: "Manage Decks" }).click();
    await page.locator(".palette-item", { hasText: "New deck" }).click();
  },
  "restoring the first deck": async (page: Page) => {
    await page.getByRole("button", { name: "Manage Decks" }).click();
    await expect(page.locator(".palette-item").first()).toBeVisible();
    // The palette takes the keys pressed in it, so press this one outside.
    await page.evaluate(() => {
      const init = { key: "P", ctrlKey: true, shiftKey: true, bubbles: true };
      document.body.dispatchEvent(new KeyboardEvent("keydown", init));
    });
    await page.getByPlaceholder("Type a command...").fill("Restore Getting");
    await page.keyboard.press("Enter");
  },
};

for (const [what, switchAway] of Object.entries(switches)) {
  test(`${what} keeps an edit that cannot be saved`, async ({ context }) => {
    const { page, other, ids } = await openTwoDecks(context);
    await editFirstCard(page, " edited");
    const [column] = await callDatabase(other, "getColumnsByDeck", ids.Two);
    const [card] = await callDatabase(other, "getCardsByColumn", column.id);
    await callDatabase(other, "deleteCard", card.id);

    await switchAway(page);
    await expect(notice(page)).toContainText("The card was deleted while you were editing it.");
    await expect(page).toHaveURL(`/d/${ids.Two}`);
    await expect(heading(page)).toHaveText("Two");
    await expect(editor(page)).toHaveText("Two 1 edited");
    expect(await callDatabase(other, "getAllDecks")).toHaveLength(4);

    await discardEdit(page);
    await switchAway(page);
    await expect(heading(page)).not.toHaveText("Two");
  });

  test(`${what} keeps a column rename that cannot be saved`, async ({ context }) => {
    const { page, other, ids } = await openTwoDecks(context);
    await page.keyboard.press("r");
    await page.getByLabel("Column name").fill("Renamed");
    await callDatabase(other, "deleteDeck", ids.Two);
    await switchAway(page);
    await expect(notice(page)).toContainText("Failed to update column");
    await expect(heading(page)).toHaveText("Two");
    await expect(page.getByLabel("Column name")).toHaveValue("Renamed");
  });

  test(`${what} leaves no empty card behind`, async ({ context }) => {
    const { page, other, ids } = await openTwoDecks(context);
    await page.keyboard.press("j");
    await page.keyboard.press("o");
    await expect(page.locator(".cm-editor.cm-focused")).toBeVisible();
    await switchAway(page);
    await expect(heading(page)).not.toHaveText("Two");
    await page.goBack();
    await expectDeck(page, "Two", ids);
    await expect(cards(page)).toHaveCount(3);
    const [column] = await callDatabase(other, "getColumnsByDeck", ids.Two);
    expect(await callDatabase(other, "getCardsByColumn", column.id)).toHaveLength(3);
  });
}

test("follows the last choice made during a slow save", async ({ context }) => {
  const { page, other, ids } = await openTwoDecks(context);
  await editFirstCard(page, " edited");
  await hang(other);
  // Adding a deck, then going back.
  await switches["adding a deck"](page);
  await page.evaluate(() => history.back());
  await expect(notice(page)).toContainText("Saving is paused.");
  await other.close();
  await expectDeck(page, "One", ids);
  expect(await callDatabase(page, "getAllDecks")).toHaveLength(4);

  // Going forward, then picking a deck.
  const leader = page;
  const second = await openTab(context, `/d/${ids.One}`);
  await switchDeck(second, "Two");
  await editFirstCard(second, " twice");
  await hang(leader);
  await second.evaluate(() => history.back());
  await expect(second).toHaveURL(`/d/${ids.One}`);
  await second.getByRole("button", { name: "Manage Decks" }).click();
  await second.locator(".palette-item", { hasText: "Three" }).click();
  await leader.close();
  await expectDeck(second, "Three", ids);
  await second.goBack();
  await expectDeck(second, "One", ids);
});

test("asks before leaving with unsaved input only", async ({ context }) => {
  const { page, ids } = await openTwoDecks(context);
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  const editorInput = page.locator(".cm-editor.cm-focused");
  // Each on another card: an edit lock outlives a reload for a while.
  for (const [card, key, input, text] of [
    [1, "a", editorInput, ""],
    [2, "a", editorInput, "x"],
    [3, "r", page.getByLabel("Column name"), ""],
    [3, "r", page.getByLabel("Column name"), "x"],
    [3, "o", editorInput, ""],
    [3, "o", editorInput, "x"],
  ] as const) {
    await page.goto(`/d/${ids.Three}`);
    await expectDeck(page, "Three", ids);
    // From the first card, whichever had focus before.
    await expect(focusedCard(page).or(page.locator(".column.focused")).first()).toBeVisible();
    await page.keyboard.press("Escape");
    for (let i = 0; i < card; i++) await page.keyboard.press("j");
    await expect(focusedCard(page)).toContainText(`Three ${card}`);
    await page.keyboard.press(key);
    await expect(input).toBeVisible();
    if (text) await page.keyboard.type(text);
    // Answered after the write that records the open deck. While that one is
    // under way, leaving asks too.
    await callDatabase(page, "getAllDecks");
    asked.length = 0;
    await page.reload();
    await expectDeck(page, "Three", ids);
    expect(asked, `"${key}" on card ${card} with "${text}"`).toEqual(text ? ["beforeunload"] : []);
  }
});

test("does not ask before leaving a database in memory", async ({ context }) => {
  const page = await openTab(context, "/?db=memory");
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  await page.keyboard.press("j");
  await page.keyboard.press("o");
  await typeInEditor(page, "gone soon");
  await page.reload();
  await expect(page.locator(".column").first()).toBeVisible();
  expect(asked).toEqual([]);
});
