import { test, expect, type Page } from "@playwright/test";
import {
  callDatabase,
  countDecks,
  firstColumn,
  hang,
  leaderDeck,
  openTab,
  patchWorker,
  runSql,
  setVisibility,
} from "./database-helpers";
import { createFreshDeck, saveAndExitEditor, typeInEditor } from "./e2e-helpers";

// The saved browser database and its use by several tabs (docs/010-web-app.md).
// Every test has a browser context of its own, and so a database of its own.

const notice = (page: Page) => page.getByRole("alert");

async function addCard(page: Page, text: string) {
  // Firefox ignores keys sent to a tab in the background.
  await page.bringToFront();
  await page.keyboard.press("o");
  await typeInEditor(page, text);
  await saveAndExitEditor(page);
}

async function cardContents(page: Page): Promise<string[]> {
  const column = await firstColumn(page);
  return (await callDatabase(page, "getCardsByColumn", column.id)).map((card) => card.content);
}

/** Create cards one after another in the tab, until `count` are answered. */
function startWriting(page: Page, columnId: string, label: string, count: number) {
  return page.evaluate(
    async ([columnId, label, count]) => {
      const path = "/src/lib/db/index.ts";
      const { getDatabase } = await import(/* @vite-ignore */ path);
      const db = await getDatabase();
      const answered: string[] = [];
      Object.assign(window, { answered });
      for (let i = 0; i < count; i++) {
        const content = `${label}-${i}`;
        await db.createCard({ column_id: columnId, content });
        answered.push(content);
      }
      return answered;
    },
    [columnId, label, count] as const,
  );
}

const answeredCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { answered?: string[] }).answered?.length ?? 0);

test("keeps notes and settings across a reload", async ({ context }) => {
  const page = await openTab(context);
  await createFreshDeck(page);
  await addCard(page, "still here");
  await page.reload();
  await expect(page.locator("h1")).toHaveText("New Deck");
  await expect(page.locator(".card")).toContainText(["still here"]);
  expect(await countDecks(page)).toBe(2);
});

test("saves what two tabs write to the same deck and to different ones", async ({ context }) => {
  const first = await openTab(context);
  const second = await openTab(context);
  await addCard(first, "from the first tab");
  await addCard(second, "from the second tab");
  expect(await cardContents(first)).toEqual(
    expect.arrayContaining(["from the first tab", "from the second tab"]),
  );

  await createFreshDeck(second);
  await addCard(second, "on another deck");
  await addCard(first, "still on the first deck");

  await Promise.all([first.reload(), second.reload()]);
  const [{ id: newDeck }, { id: firstDeck }] = await callDatabase(first, "getAllDecks");
  const contents = async (deckId: string) => {
    const [column] = await callDatabase(first, "getColumnsByDeck", deckId);
    const cards = await callDatabase(first, "getCardsByColumn", column.id);
    return cards.map((card) => card.content);
  };
  expect(await contents(newDeck)).toEqual(["on another deck"]);
  expect(await contents(firstDeck)).toContain("still on the first deck");
});

test("refuses to edit a card that is open in another tab", async ({ context }) => {
  const first = await openTab(context);
  const second = await openTab(context);
  for (const page of [first, second]) {
    await page.locator(".card").first().click();
    await page.keyboard.press("i");
    if (page === first) await expect(page.locator(".cm-editor")).toBeVisible();
  }
  await expect(notice(second)).toContainText("Card is locked");
  await expect(second.locator(".cm-editor")).toHaveCount(0);
});

test("edits a card at once whose editor was open in a tab that is gone", async ({ context }) => {
  const first = await openTab(context);
  const second = await openTab(context);
  const edit = async (page: Page) => {
    await page.bringToFront();
    await page.locator(".card").first().click();
    await page.keyboard.press("i");
    await expect(page.locator(".cm-editor")).toBeVisible();
  };
  await edit(first);
  await first.reload();
  await expect(first.locator(".card").first()).toBeVisible();
  await edit(first);
  await first.close();
  await edit(second);
  await typeInEditor(second, "from the tab that is left ");
  await saveAndExitEditor(second);
  await expect(second.locator(".card").first()).toContainText("from the tab that is left");
});

test("neither loses nor repeats writes when the leading tab closes", async ({ context }) => {
  const count = 120;
  const leaders = [await openTab(context), await openTab(context)];
  const writers = [await openTab(context), await openTab(context)];
  const column = await firstColumn(writers[0]);

  const writing = writers.map((page, i) => startWriting(page, column.id, `w${i}`, count));
  // The tabs lead in the order they were opened. Close each in mid-writing.
  for (const [i, leader] of leaders.entries()) {
    await expect.poll(() => answeredCount(writers[0])).toBeGreaterThan((i + 1) * 10);
    await leader.close();
  }
  const answered = (await Promise.all(writing)).flat();

  const cards = await callDatabase(writers[0], "getCardsByColumn", column.id);
  const written = cards.map((card) => card.content).filter((content) => /^w\d-/.test(content));
  expect(answered).toHaveLength(2 * count);
  expect([...written].sort()).toEqual([...answered].sort());
  expect(cards.map((card) => card.position)).toEqual(cards.map((_, i) => i));

  await Promise.all(writers.map((page) => page.close()));
  expect(await runSql(context, "PRAGMA integrity_check")).toEqual([["ok"]]);
});

test("hands the database to a visible tab in mid-writing", async ({ context }) => {
  const first = await openTab(context);
  const second = await openTab(context);
  await createFreshDeck(second);
  expect(await leaderDeck(first)).toBe("Getting Started");
  const column = await firstColumn(second);

  const writing = [first, second].map((page, i) => startWriting(page, column.id, `w${i}`, 60));
  for (const [hidden, shown, deck] of [
    [first, second, "New Deck"],
    [second, first, "Getting Started"],
  ] as const) {
    await setVisibility(shown, "visible");
    await setVisibility(hidden, "hidden");
    await expect.poll(() => leaderDeck(first)).toBe(deck);
  }

  const answered = (await Promise.all(writing)).flat();
  expect([...(await cardContents(first))].sort()).toEqual([...answered].sort());
});

test("pauses saving while the leading tab hangs, and resumes on its own", async ({
  context,
  browserName,
}) => {
  const leader = await openTab(context);
  const page = await openTab(context);
  await createFreshDeck(page);
  await page.keyboard.press("o");
  await typeInEditor(page, "typed while saving was paused");

  await hang(leader);
  await page.keyboard.press("Control+Enter");
  await expect(notice(page)).toHaveText(
    `Saving is paused. Another Jot Deck tab ("Getting Started") isn't responding. ` +
      "Switch to that tab or close it to continue.",
  );
  await expect(page.locator(".cm-editor")).toContainText("typed while saving was paused");

  // A tab opened now is told as well, instead of loading without end.
  const late = await context.newPage();
  await late.goto("/");
  await expect(notice(late)).toContainText(`Another Jot Deck tab ("Getting Started")`);
  await late.close();

  // Closing this tab would lose the save, so the browser asks first. Playwright's
  // Firefox closes the tab without asking.
  if (browserName === "chromium") {
    const asked = page.waitForEvent("dialog");
    await page.close({ runBeforeUnload: true });
    const dialog = await asked;
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
  }

  await leader.close();
  await expect(page.locator(".cm-editor")).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".card")).toContainText(["typed while saving was paused"]);
});

test("saves again on recovery what was saved twice during a hang", async ({ context }) => {
  const leader = await openTab(context);
  const page = await openTab(context);
  await createFreshDeck(page);
  await page.keyboard.press("Control+,");
  await page.getByLabel("Vim mode (CodeMirror)").check();
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Vim mode (CodeMirror)")).toHaveCount(0);
  await page.keyboard.press("o");
  await typeInEditor(page, "first");

  await hang(leader);
  await page.keyboard.press("Escape");
  await page.keyboard.type(":w");
  await page.keyboard.press("Enter");
  await page.keyboard.press("A");
  await page.keyboard.type(" and second");
  await page.keyboard.press("Control+Enter");
  await expect(notice(page)).toContainText("Saving is paused.");

  await leader.close();
  await expect(page.locator(".cm-editor")).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".card")).toContainText(["first and second"]);
});

test("takes over even if the server is out of reach by then", async ({ context }) => {
  const leader = await openTab(context);
  const page = await openTab(context);
  await context.route(/\.wasm/, (route) => route.abort());
  await leader.close();
  await addCard(page, "written offline");
  await expect(notice(page)).toHaveCount(0);
  expect(await cardContents(page)).toContain("written offline");
});

test("leaves the database to a tab that can open it", async ({ context }) => {
  const leader = await openTab(context);
  const broken = await context.newPage();
  await patchWorker(
    broken,
    `FileSystemFileHandle.prototype.createSyncAccessHandle = () =>
       Promise.reject(new DOMException("broken", "InvalidStateError"));`,
  );
  await broken.goto("/");
  await expect(broken.locator(".column").first()).toBeVisible();
  const healthy = await openTab(context);
  const column = await firstColumn(broken);

  const writing = startWriting(broken, column.id, "w", 60);
  await expect.poll(() => answeredCount(broken)).toBeGreaterThan(10);
  await leader.close();
  const answered = await writing;
  expect(answered).toHaveLength(60);
  const written = (await cardContents(healthy)).filter((content) => content.startsWith("w-"));
  expect([...written].sort()).toEqual([...answered].sort());
  await expect(notice(broken)).toHaveCount(0);
});

const storageFailures = {
  "creating files": `FileSystemDirectoryHandle.prototype.getFileHandle = () =>
    Promise.reject(new DOMException("full", "QuotaExceededError"));`,
  "any access": `navigator.storage.getDirectory = () =>
    Promise.reject(new DOMException("denied", "SecurityError"));`,
};
for (const [what, code] of Object.entries(storageFailures)) {
  test(`shows no empty deck in place of saved notes when ${what} fails`, async ({ context }) => {
    const first = await openTab(context);
    await addCard(first, "still here");
    await first.close();
    await patchWorker(context, code);
    const page = await context.newPage();
    await page.goto("/");
    // SQLite tries for a while, as the files may be in use.
    await expect(notice(page)).toContainText("Jot Deck could not open its database.", {
      timeout: 60_000,
    });
    await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
    await expect(page.locator(".column")).toHaveCount(0);

    await context.unrouteAll();
    await page.reload();
    await expect(page.getByText("still here")).toBeVisible();
  });
}

test("creates the first deck once when several tabs start together", async ({ context }) => {
  const pages = await Promise.all(Array.from({ length: 4 }, () => openTab(context)));
  for (const page of pages) await expect(page.locator("h1")).toHaveText("Getting Started");
  expect(await countDecks(pages[0])).toBe(1);
  expect(await cardContents(pages[0])).toHaveLength(2);
});

test.describe("on the very first launch", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("offers the tutorial in one of several tabs, and not again", async ({ context }) => {
    const pages = await Promise.all(Array.from({ length: 4 }, () => openTab(context)));
    const offers = async () => {
      const counts = pages.map((page) => page.locator("dialog.tutorial-prompt").count());
      return (await Promise.all(counts)).reduce((sum, count) => sum + count, 0);
    };
    await expect.poll(offers).toBe(1);
    await pages[0].waitForTimeout(500);
    expect(await offers()).toBe(1);

    await Promise.all(pages.map((page) => page.close()));
    const later = await openTab(context);
    await later.waitForTimeout(500);
    await expect(later.locator("dialog.tutorial-prompt")).toHaveCount(0);
  });
});

test("opens a database saved with an older schema", async ({ context }) => {
  await (await openTab(context)).close();
  await runSql(
    context,
    `DROP TABLE applied_writes; DROP TABLE change_counter; PRAGMA user_version = 1;
     UPDATE decks SET name = 'From an old version';`,
  );

  const page = await openTab(context);
  await expect(page.locator("h1")).toHaveText("From an old version");
  await addCard(page, "written after the upgrade");
  expect(await cardContents(page)).toContain("written after the upgrade");
});

test("does not open a database saved by a newer version", async ({ context }) => {
  await (await openTab(context)).close();
  await runSql(context, "PRAGMA user_version = 999");

  const page = await context.newPage();
  await page.goto("/");
  await expect(notice(page)).toContainText("Jot Deck could not open its database.");
  await expect(notice(page)).toContainText("saved by a newer version of Jot Deck");
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await page.close();
  expect(await runSql(context, "SELECT name FROM decks")).toEqual([["Getting Started"]]);
});

test.describe("without saving", () => {
  const notSaved = (page: Page) => page.getByText("Notes are not saved in this tab.");

  test("?db=memory starts empty on every load", async ({ context }) => {
    const page = await openTab(context, "/?db=memory");
    await expect(notSaved(page)).toBeVisible();
    await createFreshDeck(page);
    await expect(page.locator("h1")).toHaveText("New Deck");
    await page.reload();
    await expect(page.locator("h1")).toHaveText("Getting Started");
  });

  test("falls back to memory when the browser cannot save", async ({ context }) => {
    await patchWorker(context, `Object.defineProperty(navigator, "locks", { value: undefined });`);
    const page = await openTab(context);
    await expect(notSaved(page)).toBeVisible();
    await addCard(page, "usable all the same");
    await expect(page.getByText("usable all the same")).toBeVisible();
  });
});
