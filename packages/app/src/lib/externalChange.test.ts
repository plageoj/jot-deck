import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Column, Deck } from "#lib/types.ts";
import type { DatabaseBackend } from "#lib/db/types.ts";
import { createInProcessBackend } from "./db/__fixtures__/inProcessBackend";

// What another tab or process does to a real database, as this window takes it
// over: DeckData.applyExternalChange together with the focus that follows it.

let backend: DatabaseBackend;
vi.mock("#lib/db/index.ts", () => ({ getDatabase: async () => backend, isTauri: () => false }));

const { DeckData } = await import("./deckData.svelte");
const { FocusManager } = await import("./focusManager.svelte");
const { ActionDispatcher } = await import("./actionDispatcher.svelte");

let data: InstanceType<typeof DeckData>;
let focus: InstanceType<typeof FocusManager>;
let deck: Deck;
let columns: Column[];
/** Ids by content. */
let card: Record<string, string>;

const apply = () => data.applyExternalChange(() => true);
const focusedColumn = () => data.columns[focus.focusedColumnIndex]?.name;
const focusedCard = () =>
  data.cardsByColumn[data.columns[focus.focusedColumnIndex]?.id]?.[focus.focusedCardIndex]?.content;
const contents = (index: number) =>
  data.cardsByColumn[data.columns[index].id].map(({ content }) => content);

function focusOn(content: string) {
  for (const [columnIndex, { id }] of data.columns.entries()) {
    const cardIndex = data.cardsByColumn[id].findIndex((each) => each.content === content);
    if (cardIndex !== -1) focus.handleFocusCard(columnIndex, cardIndex);
  }
}

beforeEach(async () => {
  localStorage.clear();
  backend = createInProcessBackend();
  deck = await backend.createDeck({ name: "Deck" });
  columns = [];
  card = {};
  for (const name of ["A", "B", "C"]) {
    const column = await backend.createColumn({ deck_id: deck.id, name });
    columns.push(column);
    for (const n of name === "C" ? [] : [1, 2, 3]) {
      const content = `${name}${n}`;
      card[content] = (await backend.createCard({ column_id: column.id, content })).id;
    }
  }
  data = new DeckData();
  focus = new FocusManager(data);
  await data.init();
  focus.setCurrentDeck(deck.id);
  focus.clampToLoadedDeck();
});

afterEach(() => vi.restoreAllMocks());

describe("focus after an external change", () => {
  it("stays on the card that others move or insert cards around", async () => {
    focusOn("B2");
    await backend.createCard({ column_id: columns[1].id, content: "new", position: 0 });
    await backend.moveColumn(columns[1].id, 0);
    await apply();
    expect([focusedColumn(), focusedCard(), focus.focusMode]).toEqual(["B", "B2", "card"]);
    expect(focus.focusedCardIndex).toBe(2);
  });

  it("follows a card to another column and brings that into view", async () => {
    const scroll = vi.fn();
    focus.onScrollToColumn = scroll;
    focusOn("A2");
    await backend.moveCardToColumn(card.A2, columns[1].id);
    await apply();
    expect([focusedColumn(), focusedCard()]).toEqual(["B", "A2"]);
    await vi.waitFor(() => expect(scroll).toHaveBeenCalledWith(1));
  });

  it.each([
    ["the next card", ["A2"], "A3"],
    ["the previous card at the end", ["A2", "A3"], "A1"],
  ])("goes to %s when the card is deleted", async (_what, deleted, expected) => {
    focusOn("A2");
    for (const content of deleted) await backend.deleteCard(card[content]);
    await apply();
    expect([focusedCard(), focus.focusMode]).toEqual([expected, "card"]);
  });

  it("goes to the column when its last card is deleted, also below a palette", async () => {
    focusOn("B1");
    focus.openPalette("deck");
    for (const content of ["B1", "B2", "B3"]) await backend.deleteCard(card[content]);
    await apply();
    focus.closePalette();
    expect([focusedColumn(), focus.focusMode]).toEqual(["B", "column"]);
    await backend.createCard({ column_id: columns[1].id, content: "again" });
    await apply();
    focusOn("again");
    await data.deleteCard((await backend.getCardsByColumn(columns[1].id))[0].id);
    expect(focus.focusMode).toBe("column");
  });

  it("follows the focused column, or goes to a neighbour when it is deleted", async () => {
    focus.handleFocusColumn(1);
    await backend.moveColumn(columns[1].id, 2);
    await apply();
    expect(focusedColumn()).toBe("B");
    await backend.moveColumn(columns[1].id, 0);
    await backend.deleteColumn(columns[1].id);
    await apply();
    expect([focusedColumn(), focus.focusMode]).toEqual(["C", "column"]);
  });

  it("remembers the card of other columns, and of a neighbour it goes to", async () => {
    focusOn("B2");
    focusOn("A1");
    await backend.createCard({ column_id: columns[1].id, content: "new", position: 0 });
    await backend.deleteColumn(columns[0].id);
    await apply();
    expect([focusedColumn(), focusedCard(), focus.focusMode]).toEqual(["B", "B2", "card"]);
  });

  it("has nowhere to go on a deck without columns", async () => {
    focusOn("A2");
    for (const { id } of columns) await backend.deleteColumn(id);
    await apply();
    expect([focus.focusedColumnIndex, focus.focusedCardIndex, focus.focusMode]).toEqual([
      0,
      0,
      "column",
    ]);
  });

  it("follows as well when the change comes in with an own one", async () => {
    focusOn("A2");
    await backend.createCard({ column_id: columns[0].id, content: "new", position: 0 });
    await data.updateCardScore(card.A2, 1);
    expect(focusedCard()).toBe("A2");
  });

  it("returns to the card an undo brings back", async () => {
    focusOn("A2");
    await data.deleteCard(card.A2);
    expect(focusedCard()).toBe("A3");
    await data.history.undo();
    expect(focusedCard()).toBe("A2");
    await data.history.redo();
    focusOn("B1");
    await data.history.undo();
    expect(focusedCard()).toBe("B1");
  });

  it.each(["A", "C"])("returns to column %s when an undo brings it back", async (name) => {
    const index = data.columns.findIndex((column) => column.name === name);
    focus.handleFocusColumn(index);
    await data.deleteColumn(columns[index].id);
    expect(focusedColumn()).toBe("B");
    await data.history.undo();
    expect([focusedColumn(), focus.focusMode]).toEqual([name, "column"]);
  });

  it("stays when the user went elsewhere before an undo brings a column back", async () => {
    focus.handleFocusColumn(0);
    await data.deleteColumn(columns[0].id);
    focus.handleFocusColumn(1);
    await data.history.undo();
    expect(focusedColumn()).toBe("C");
  });

  it("stays when the deleted column did not have focus, though it once had", async () => {
    focus.handleFocusColumn(0);
    await backend.deleteColumn(columns[0].id);
    await apply();
    await backend.restoreColumn(columns[0].id);
    await apply();
    expect(focusedColumn()).toBe("B");
    await data.deleteColumn(columns[0].id);
    await data.history.undo();
    expect(focusedColumn()).toBe("B");
  });

  it("returns to the card of a restored column", async () => {
    focusOn("A2");
    focus.saveCurrentCardIndex();
    await data.deleteColumn(columns[0].id);
    expect([focusedColumn(), focus.focusMode]).toEqual(["B", "card"]);
    await data.history.undo();
    expect([focusedCard(), focus.focusMode]).toEqual(["A2", "card"]);
  });
});

it("marks no card as rewritten in the browser, whatever other tabs write", async () => {
  await backend.replaceCardContent(card.A1, "A1", "theirs");
  await apply();
  expect(contents(0)).toEqual(["theirs", "A2", "A3"]);
  expect(data.rewrittenContent).toEqual({});
});

describe("keys after an external change", () => {
  let dispatcher: InstanceType<typeof ActionDispatcher>;
  const press = (key: string) =>
    dispatcher.handleKeydown(new KeyboardEvent("keydown", { key, cancelable: true }));

  beforeEach(() => {
    vi.spyOn(KeyboardEvent.prototype, "target", "get").mockReturnValue(document.body);
    dispatcher = new ActionDispatcher(data, focus);
    focusOn("A2");
  });

  afterEach(() => dispatcher.destroy());

  it("dd deletes the card on which it was started", async () => {
    press("d");
    await backend.createCard({ column_id: columns[0].id, content: "new", position: 0 });
    await apply();
    press("d");
    await vi.waitFor(() => expect(contents(0)).toEqual(["new", "A1", "A3"]));
  });

  it("dd spares the card that took the place of the one it was started on", async () => {
    const remove = vi.spyOn(backend, "deleteCard");
    press("d");
    await backend.deleteCard(card.A2);
    remove.mockClear();
    await apply();
    press("d");
    await data.refreshDeck();
    expect(remove).not.toHaveBeenCalled();
    expect(contents(0)).toEqual(["A1", "A3"]);
  });
});

describe("keys while a deletion comes in with a load of this window's own", () => {
  let dispatcher: InstanceType<typeof ActionDispatcher>;
  let remove: ReturnType<typeof vi.spyOn>;
  const press = (key: string) =>
    dispatcher.handleKeydown(new KeyboardEvent("keydown", { key, cancelable: true }));

  beforeEach(() => {
    vi.spyOn(KeyboardEvent.prototype, "target", "get").mockReturnValue(document.body);
    dispatcher = new ActionDispatcher(data, focus);
    focusOn("A2");
  });

  afterEach(() => dispatcher.destroy());

  it.each<[string, () => Promise<unknown>]>([
    ["a score", () => data.updateCardScore(card.A1, 1)],
    ["a move", () => data.moveCard(card.A1, 1)],
    ["the end of a stream", () => data.refreshDeck()],
    ["a deletion of another card", () => data.deleteCard(card.A1)],
  ])("dd spares the neighbour after %s", async (_what, act) => {
    await backend.deleteCard(card.A2);
    press("d");
    await act();
    expect(focusedCard()).toBe("A3");
    remove = vi.spyOn(backend, "deleteCard");
    press("d");
    await data.refreshDeck();
    expect(remove).not.toHaveBeenCalled();
    expect(contents(0)).toContain("A3");
  });

  it("dd spares the neighbour of a column deleted elsewhere", async () => {
    focus.handleFocusColumn(1);
    await backend.deleteColumn(columns[1].id);
    press("d");
    await data.updateCardScore(card.A1, 1);
    press("d");
    await data.refreshDeck();
    expect(data.columns.map(({ name }) => name)).toEqual(["A", "C"]);
  });

  it("dddd deletes two cards, also if the first one is gone before its answer", async () => {
    const original = backend.deleteCard.bind(backend);
    vi.spyOn(backend, "deleteCard").mockImplementationOnce(async (id) => {
      await original(id);
      press("d");
      await apply();
    });
    press("d");
    press("d");
    await vi.waitFor(() => expect(contents(0)).toEqual(["A1", "A3"]));
    press("d");
    await vi.waitFor(() => expect(contents(0)).toEqual(["A1"]));
  });

  it("dd spares the neighbour when a card that was restored here is deleted elsewhere", async () => {
    await data.deleteCard(card.A2);
    await data.history.undo();
    vi.spyOn(backend, "deleteCard").mockRejectedValueOnce(new Error("offline"));
    await data.deleteCard(card.A2);
    await backend.deleteCard(card.A2);
    press("d");
    await data.updateCardScore(card.A1, 1);
    press("d");
    await data.refreshDeck();
    expect(contents(0)).toEqual(["A1", "A3"]);
  });
});

describe("decks after an external change", () => {
  it("shows a new name and new decks, and keeps focus", async () => {
    focusOn("A2");
    await backend.updateDeck(deck.id, "Renamed");
    await backend.createDeck({ name: "Another" });
    await apply();
    expect(data.currentDeck?.name).toBe("Renamed");
    expect(data.decks.map(({ name }) => name).sort()).toEqual(["Another", "Renamed"]);
    expect(focusedCard()).toBe("A2");
  });

  it("switches to a remaining deck and says so", async () => {
    await backend.createDeck({ name: "Remaining" });
    await backend.deleteDeck(deck.id);
    await apply();
    expect(data.currentDeck?.name).toBe("Remaining");
    expect(data.isDeckLoaded).toBe(true);
    expect(data.error).toBe(
      'The deck "Deck" was deleted outside this window. Now showing "Remaining".',
    );
  });

  it("copes without any deck, until there is one again", async () => {
    await backend.deleteDeck(deck.id);
    await apply();
    expect([data.currentDeck, data.columns]).toEqual([null, []]);
    data.error = null;
    await backend.createDeck({ name: "First" });
    await apply();
    expect(data.currentDeck?.name).toBe("First");
    expect(data.error).toBeNull();
  });

  it("reports a failure to read them", async () => {
    vi.spyOn(backend, "getAllDecks").mockRejectedValueOnce(new Error("offline"));
    expect(await apply()).toBe(false);
    expect(data.error).toBe("Failed to reload decks: Error: offline");
    expect(await apply()).toBe(true);
  });

  it("reports a failure to read the deck shown instead of a deleted one", async () => {
    await backend.createDeck({ name: "Other" });
    await backend.deleteDeck(deck.id);
    vi.spyOn(backend, "getDeckSnapshot").mockRejectedValueOnce(new Error("offline"));
    expect(await apply()).toBe(false);
    expect(data.currentDeck?.name).toBe("Other");
    expect(await apply()).toBe(true);
    expect(data.isDeckLoaded).toBe(true);
  });

  it("reports a failure to read the board", async () => {
    vi.spyOn(backend, "getDeckSnapshot").mockRejectedValueOnce(new Error("offline"));
    expect(await apply()).toBe(false);
    expect(data.error).toBe("Failed to reload deck: Error: offline");
    expect(await apply()).toBe(true);
  });
});

describe("an external change at a bad moment", () => {
  it("is dropped when the user got busy meanwhile", async () => {
    await backend.updateDeck(deck.id, "Renamed");
    await backend.deleteCard(card.A1);
    await data.applyExternalChange(() => false);
    expect(data.currentDeck?.name).toBe("Deck");
    let answers = 0;
    await data.applyExternalChange(() => ++answers === 1);
    expect(contents(0)).toEqual(["A1", "A2", "A3"]);
  });

  /** Runs `during` once the board has been read, before the answer arrives. */
  function whileLoading(during: () => Promise<unknown>) {
    const read = backend.getDeckSnapshot.bind(backend);
    vi.spyOn(backend, "getDeckSnapshot").mockImplementationOnce(async (id) => {
      const snapshot = await read(id);
      await new Promise((resolve) => setTimeout(resolve));
      await during();
      return snapshot;
    });
  }

  it("does not take back what the user did while it was loading", async () => {
    whileLoading(async () => {
      await data.createCard(columns[2].id, "mine");
      await data.createColumn();
      await data.renameColumn(columns[0].id, "Mine");
    });
    await apply();
    expect(contents(2)).toEqual(["mine"]);
    expect(data.columns.map(({ name }) => name)).toEqual(["Mine", "B", "C", "Column 4"]);
  });

  it("does not take back a new deck while the list was loading", async () => {
    const read = backend.getAllDecks.bind(backend);
    vi.spyOn(backend, "getAllDecks").mockImplementationOnce(async () => {
      const decks = await read();
      await data.createDeck();
      return decks;
    });
    await apply();
    expect(data.currentDeck?.name).toBe("New Deck");
    expect(data.decks).toHaveLength(2);
  });

  it("does not supersede the load an own action waits for", async () => {
    let applied: Promise<boolean> | undefined;
    whileLoading(async () => void (applied = apply()));
    expect(await data.refreshDeck()).toBe(true);
    await applied;
  });

  it("shows a card once that both it and the user's action bring in", async () => {
    const create = backend.createCard.bind(backend);
    vi.spyOn(backend, "createCard").mockImplementationOnce(async (params) => {
      const created = await create(params);
      await apply();
      return created;
    });
    const createColumn = backend.createColumn.bind(backend);
    vi.spyOn(backend, "createColumn").mockImplementationOnce(async (params) => {
      const created = await createColumn(params);
      await apply();
      return created;
    });
    await data.createCard(columns[2].id, "once");
    await data.createColumn();
    expect(contents(2)).toEqual(["once"]);
    expect(data.columns).toHaveLength(4);
  });

  it("keeps the order when a later card came in with the one created here", async () => {
    const create = backend.createCard.bind(backend);
    vi.spyOn(backend, "createCard").mockImplementationOnce(async (params) => {
      const created = await create(params);
      await create({ column_id: columns[2].id, content: "later" });
      await apply();
      return created;
    });
    await data.createCard(columns[2].id, "mine");
    expect(contents(2)).toEqual(["mine", "later"]);
  });

  it("does not see a card in neither column while it moves", async () => {
    // Between the reads of the two columns, if there were several.
    const read = backend.getCardsByColumn.bind(backend);
    vi.spyOn(backend, "getCardsByColumn").mockImplementation(async (id) => {
      const cards = await read(id);
      if (id === columns[1].id) await backend.moveCardToColumn(card.A2, id);
      return cards;
    });
    focusOn("A2");
    await apply();
    expect(focusedCard()).toBe("A2");
  });

  it("is not watched for when the database did not open", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = new DeckData();
    const working = backend;
    backend = Promise.reject(new Error("no storage")) as unknown as DatabaseBackend;
    await failing.init();
    backend = working;
    expect(failing.databaseError).toBe("no storage");
    await expect(failing.watchExternalChanges()).resolves.toBeUndefined();
  });
});

describe("an edit during external changes", () => {
  it("is saved although others moved cards around it", async () => {
    const session = (await data.startCardEdit(card.A2))!;
    await new Promise((resolve) => setTimeout(resolve, 2)); // for another timestamp
    await backend.moveCard(card.A1, 2);
    expect(await data.saveCardEdit(session, "edited", true)).toBe(true);
    expect((await backend.getCard(card.A2)).content).toBe("edited");
  });

  it.each([
    ["the card", () => backend.deleteCard(card.A2)],
    ["the deck", () => backend.deleteDeck(deck.id)],
  ])("explains why it cannot be saved when %s was deleted, and can be left", async (_, remove) => {
    const session = (await data.startCardEdit(card.A2))!;
    await remove();
    expect(await data.saveCardEdit(session, "edited", true)).toBe(false);
    expect(data.error).toContain("The card was deleted while you were editing it.");
    data.error = null;
    expect(await data.cancelCardEdit(session)).toBe(true);
    expect(data.error).toBeNull();
  });

  it("can be left when a new card was deleted before it got content", async () => {
    const created = (await data.createNewCard(columns[0].id))!;
    const session = (await data.startCardEdit(created.id))!;
    await backend.deleteCard(created.id);
    expect(await data.cancelCardEdit(session)).toBe(true);
    expect(data.error).toBeNull();
    expect(contents(0)).toEqual(["A1", "A2", "A3"]);
  });
});

describe("undo after a column was deleted elsewhere", () => {
  it.each<[string, () => Promise<unknown>]>([
    ["moving a card out of it", () => data.moveCardToColumn(card.A1, columns[1].id)],
    ["deleting a card in it", () => data.deleteCard(card.A1)],
  ])("drops %s and goes on with the step before", async (_, act) => {
    await data.renameColumn(columns[1].id, "Renamed");
    await act();
    await backend.deleteColumn(columns[0].id);

    await expect(data.history.undo()).rejects.toThrow("The column of this card has been deleted.");
    expect(data.columns.map(({ name }) => name)).toEqual(["Renamed", "C"]);
    expect(await backend.getCardsByColumn(columns[0].id)).toEqual([]);
    await data.history.undo();
    expect(data.columns.map(({ name }) => name)).toEqual(["B", "C"]);
  });
});

it("shows a dismissed new card that stays because another tab scored it", async () => {
  // All in the same millisecond, so that the version of the card does not change.
  vi.useFakeTimers({ toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const created = (await data.createNewCard(columns[2].id))!;
  const session = (await data.startCardEdit(created.id))!;
  await backend.updateCardScore(created.id, 1);
  expect(await data.cancelCardEdit(session)).toBe(true);
  expect(data.cardsByColumn[columns[2].id]).toMatchObject([
    { id: created.id, score: 1, locked_by: null },
  ]);
});
