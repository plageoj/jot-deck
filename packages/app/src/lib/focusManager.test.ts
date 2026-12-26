import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeCard, makeColumn, makeDeck } from "./__fixtures__/models";
import { boardState, resetBoardState } from "./__fixtures__/boardBackend";

vi.mock("#lib/db/index.ts", async () => {
  const { mockBackend } = await import("./__fixtures__/boardBackend");
  return { getDatabase: async () => mockBackend };
});

const { DeckData } = await import("./deckData.svelte");
const { FocusManager, FOCUS_STATE_PREFIX } = await import("./focusManager.svelte");

const focusKey = (deckId: string) => FOCUS_STATE_PREFIX + deckId;

describe("FocusManager persistence", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetBoardState();
  });

  it("persists focusedColumnIndex and lastFocusedCardByColumn per deck", async () => {
    const data = new DeckData();
    const focus = new FocusManager(data);

    focus.setCurrentDeck("deck-1");
    focus.focusedColumnIndex = 2;
    focus.lastFocusedCardByColumn["col-a"] = 5;
    focus.persistCurrent();

    const raw = localStorage.getItem(focusKey("deck-1"));
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.focusedColumnIndex).toBe(2);
    expect(parsed.lastFocusedCardByColumn["col-a"]).toBe(5);
  });

  it("persists focusMode (column/card) and reduces edit/command to column", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);

    focus.setCurrentDeck("deck-1");
    focus.focusMode = "card";
    focus.persistCurrent();
    expect(JSON.parse(localStorage.getItem(focusKey("deck-1"))!).focusMode).toBe("card");

    focus.focusMode = "edit";
    focus.persistCurrent();
    expect(JSON.parse(localStorage.getItem(focusKey("deck-1"))!).focusMode).toBe("column");

    focus.focusMode = "command";
    focus.persistCurrent();
    expect(JSON.parse(localStorage.getItem(focusKey("deck-1"))!).focusMode).toBe("column");
  });

  it("clampToLoadedDeck restores card mode when the focused column has cards", async () => {
    boardState.decks = [makeDeck("deck-1")];
    boardState.columns = [makeColumn("col-x", "deck-1")];
    boardState.cardsByColumn = new Map([
      ["col-x", [makeCard("c1", "col-x"), makeCard("c2", "col-x")]],
    ]);

    localStorage.setItem(
      focusKey("deck-1"),
      JSON.stringify({
        focusedColumnIndex: 0,
        lastFocusedCardByColumn: { "col-x": 1 },
        focusMode: "card",
      }),
    );

    const data = new DeckData();
    await data.init();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    // Mode is parked on `column` until clamp runs.
    expect(focus.focusMode).toBe("column");
    focus.clampToLoadedDeck();

    expect(focus.focusMode).toBe("card");
    expect(focus.focusedCardIndex).toBe(1);
  });

  it("keeps a palette opened while the deck loads, and returns to the restored mode", async () => {
    boardState.decks = [makeDeck("deck-1")];
    boardState.columns = [makeColumn("col-x", "deck-1")];
    boardState.cardsByColumn = new Map([["col-x", [makeCard("c1", "col-x")]]]);
    localStorage.setItem(
      focusKey("deck-1"),
      JSON.stringify({ focusedColumnIndex: 0, lastFocusedCardByColumn: {}, focusMode: "card" }),
    );

    const data = new DeckData();
    await data.init();
    const focus = new FocusManager(data);
    focus.openPalette("command");
    focus.setCurrentDeck("deck-1");
    expect(focus.focusMode).toBe("command");
    focus.clampToLoadedDeck();
    expect(focus.focusMode).toBe("command");
    expect(focus.activePalette).toBe("command");
    focus.closePalette();
    expect(focus.focusMode).toBe("card");
  });

  it("clampToLoadedDeck falls back to column mode when restored card column is empty", async () => {
    boardState.decks = [makeDeck("deck-1")];
    boardState.columns = [makeColumn("col-empty", "deck-1")];
    boardState.cardsByColumn = new Map([["col-empty", []]]);

    localStorage.setItem(
      focusKey("deck-1"),
      JSON.stringify({
        focusedColumnIndex: 0,
        lastFocusedCardByColumn: {},
        focusMode: "card",
      }),
    );

    const data = new DeckData();
    await data.init();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.clampToLoadedDeck();

    expect(focus.focusMode).toBe("column");
  });

  it("includes the current focused card index for the focused column when persisting", async () => {
    boardState.decks = [makeDeck("deck-1")];
    boardState.columns = [makeColumn("col-x", "deck-1", { position: 0 }), makeColumn("col-y", "deck-1", { position: 1 })];
    boardState.cardsByColumn = new Map([
      ["col-x", [makeCard("c1", "col-x"), makeCard("c2", "col-x")]],
      ["col-y", [makeCard("c3", "col-y"), makeCard("c4", "col-y"), makeCard("c5", "col-y")]],
    ]);

    const data = new DeckData();
    await data.init();

    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.focusedColumnIndex = 1; // col-y
    focus.focusedCardIndex = 2; // c5
    focus.persistCurrent();

    const parsed = JSON.parse(localStorage.getItem(focusKey("deck-1"))!);
    expect(parsed.focusedColumnIndex).toBe(1);
    expect(parsed.lastFocusedCardByColumn["col-y"]).toBe(2);
  });

  it("setCurrentDeck saves prior deck state and loads new deck state", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);

    focus.setCurrentDeck("deck-A");
    focus.focusedColumnIndex = 3;
    focus.lastFocusedCardByColumn["col-1"] = 7;

    // Pre-seed state for deck-B.
    localStorage.setItem(
      focusKey("deck-B"),
      JSON.stringify({
        focusedColumnIndex: 1,
        lastFocusedCardByColumn: { "col-2": 4 },
      }),
    );

    focus.setCurrentDeck("deck-B");
    expect(focus.focusedColumnIndex).toBe(1);
    expect(focus.lastFocusedCardByColumn["col-2"]).toBe(4);

    // Switching back restores deck-A boardState.
    focus.setCurrentDeck("deck-A");
    expect(focus.focusedColumnIndex).toBe(3);
    expect(focus.lastFocusedCardByColumn["col-1"]).toBe(7);
  });

  it("setCurrentDeck resets to defaults when no saved state exists", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 5;
    focus.lastFocusedCardByColumn["col-stale"] = 9;

    focus.setCurrentDeck("fresh-deck");

    expect(focus.focusedColumnIndex).toBe(0);
    expect(focus.lastFocusedCardByColumn).toEqual({});
    expect(focus.focusedCardIndex).toBe(0);
  });

  it("clampToLoadedDeck applies saved card index for the restored column", async () => {
    boardState.decks = [makeDeck("deck-1")];
    boardState.columns = [makeColumn("col-x", "deck-1", { position: 0 }), makeColumn("col-y", "deck-1", { position: 1 })];
    boardState.cardsByColumn = new Map([
      ["col-x", [makeCard("c1", "col-x")]],
      ["col-y", [makeCard("c2", "col-y"), makeCard("c3", "col-y"), makeCard("c4", "col-y")]],
    ]);

    localStorage.setItem(
      focusKey("deck-1"),
      JSON.stringify({
        focusedColumnIndex: 1,
        lastFocusedCardByColumn: { "col-y": 2 },
      }),
    );

    const data = new DeckData();
    await data.init();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.clampToLoadedDeck();

    expect(focus.focusedColumnIndex).toBe(1);
    expect(focus.focusedCardIndex).toBe(2);
  });

  it("clampToLoadedDeck clamps focusedColumnIndex to available columns", async () => {
    boardState.decks = [makeDeck("deck-1")];
    boardState.columns = [makeColumn("col-only", "deck-1", { position: 0 })];
    boardState.cardsByColumn = new Map([["col-only", [makeCard("c1", "col-only")]]]);

    localStorage.setItem(
      focusKey("deck-1"),
      JSON.stringify({
        focusedColumnIndex: 9, // out of range
        lastFocusedCardByColumn: {},
      }),
    );

    const data = new DeckData();
    await data.init();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.clampToLoadedDeck();

    expect(focus.focusedColumnIndex).toBe(0);
  });

  it("clampToLoadedDeck clamps stale card index against the actual card list", async () => {
    boardState.decks = [makeDeck("deck-1")];
    boardState.columns = [makeColumn("col-x", "deck-1")];
    boardState.cardsByColumn = new Map([
      ["col-x", [makeCard("c1", "col-x"), makeCard("c2", "col-x")]],
    ]);

    localStorage.setItem(
      focusKey("deck-1"),
      JSON.stringify({
        focusedColumnIndex: 0,
        lastFocusedCardByColumn: { "col-x": 99 },
      }),
    );

    const data = new DeckData();
    await data.init();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.clampToLoadedDeck();

    // Stale saved index falls back to last available card (length-1).
    expect(focus.focusedCardIndex).toBe(1);
  });

  it("clearStateFor removes persisted focus state for a deck", () => {
    localStorage.setItem(
      focusKey("doomed"),
      JSON.stringify({ focusedColumnIndex: 4, lastFocusedCardByColumn: {} }),
    );
    expect(localStorage.getItem(focusKey("doomed"))).not.toBeNull();

    FocusManager.clearStateFor("doomed");

    expect(localStorage.getItem(focusKey("doomed"))).toBeNull();
  });

  it("prefers the state of this tab over the one that other tabs share", () => {
    const save = (storage: Storage, focusedColumnIndex: number) =>
      storage.setItem(focusKey("deck-A"), JSON.stringify({ focusedColumnIndex }));
    save(localStorage, 1);
    const inNewTab = new FocusManager(new DeckData());
    inNewTab.setCurrentDeck("deck-A");
    expect(inNewTab.focusedColumnIndex).toBe(1);

    save(sessionStorage, 2);
    const afterReload = new FocusManager(new DeckData());
    afterReload.setCurrentDeck("deck-A");
    expect(afterReload.focusedColumnIndex).toBe(2);

    afterReload.focusedColumnIndex = 3;
    afterReload.persistCurrent();
    for (const storage of [sessionStorage, localStorage]) {
      expect(JSON.parse(storage.getItem(focusKey("deck-A"))!).focusedColumnIndex).toBe(3);
    }
    FocusManager.clearStateFor("deck-A");
    for (const storage of [sessionStorage, localStorage]) {
      expect(storage.getItem(focusKey("deck-A"))).toBeNull();
    }
  });

  it("does not restore an outdated state of a tab whose storage is full", () => {
    const focus = new FocusManager(new DeckData());
    focus.setCurrentDeck("deck-A");
    focus.persistCurrent();
    const setItem = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (this === sessionStorage) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    });
    focus.focusedColumnIndex = 3;
    focus.persistCurrent();
    spy.mockRestore();
    const afterReload = new FocusManager(new DeckData());
    afterReload.setCurrentDeck("deck-A");
    expect(afterReload.focusedColumnIndex).toBe(3);
  });

  it("works without storage", () => {
    const blocked = () => {
      throw new DOMException("denied", "SecurityError");
    };
    const spies = (["getItem", "setItem", "removeItem"] as const).map((method) =>
      vi.spyOn(Storage.prototype, method).mockImplementation(blocked),
    );
    const focus = new FocusManager(new DeckData());
    focus.setCurrentDeck("deck-A");
    focus.persistCurrent();
    FocusManager.clearStateFor("deck-A");
    expect(focus.focusedColumnIndex).toBe(0);
    for (const spy of spies) spy.mockRestore();
  });

  it("keeps the focused card when the deck is switched, which empties the board first", async () => {
    boardState.decks = [makeDeck("deck-1"), makeDeck("deck-2")];
    boardState.columns = [makeColumn("col-x", "deck-1")];
    boardState.cardsByColumn = new Map([
      ["col-x", ["c1", "c2", "c3"].map((id) => makeCard(id, "col-x"))],
    ]);
    const data = new DeckData();
    await data.init();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.handleFocusCard(0, 1);
    // An open palette stands for the mode it returns to.
    focus.openPalette("deck");
    focus.persistCurrent();
    focus.closePalette();

    void data.selectDeck(data.decks[1]);
    focus.setCurrentDeck("deck-2");
    await data.selectDeck(data.decks[0]);
    focus.setCurrentDeck("deck-1");
    focus.clampToLoadedDeck();
    expect(focus.focusMode).toBe("card");
    expect(focus.focusedCardIndex).toBe(1);
  });

  it("ignores corrupted saved state", () => {
    localStorage.setItem(focusKey("bad"), "{ not json");
    const data = new DeckData();
    const focus = new FocusManager(data);

    focus.setCurrentDeck("bad");

    expect(focus.focusedColumnIndex).toBe(0);
    expect(focus.lastFocusedCardByColumn).toEqual({});
  });
});

describe("FocusManager rapid deck switch race condition", () => {
  const shouldClamp = FocusManager.shouldClampForLoadedDeck;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetBoardState();
  });

  it("skips clampToLoadedDeck when loadedDeckId belongs to a stale deck switch", () => {
    expect(
      shouldClamp({
        loaded: "deck-B",
        restoredForDeckId: null,
        currentDeckId: "deck-C",
      }),
    ).toBe(false);
  });

  it("runs clampToLoadedDeck once loadedDeckId catches up to the current deck", () => {
    expect(
      shouldClamp({
        loaded: "deck-C",
        restoredForDeckId: null,
        currentDeckId: "deck-C",
      }),
    ).toBe(true);
  });

  it("does not re-run clampToLoadedDeck for a deck that has already been restored", () => {
    expect(
      shouldClamp({
        loaded: "deck-C",
        restoredForDeckId: "deck-C",
        currentDeckId: "deck-C",
      }),
    ).toBe(false);
  });

  it("shouldClampForLoadedDeck returns false when no deck has loaded yet", () => {
    expect(
      FocusManager.shouldClampForLoadedDeck({
        loaded: null,
        restoredForDeckId: null,
        currentDeckId: "deck-A",
      }),
    ).toBe(false);
  });
});

describe("FocusManager focus helpers", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetBoardState();
  });

  it("saveCurrentCardIndex stores focusedCardIndex under the focused column", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1"), makeColumn("col-y", "deck-1")];
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 1;
    focus.focusedCardIndex = 4;
    focus.saveCurrentCardIndex();

    expect(focus.lastFocusedCardByColumn["col-y"]).toBe(4);
    expect(focus.lastFocusedCardByColumn["col-x"]).toBeUndefined();
  });

  it("saveCurrentCardIndex is a no-op when focusedColumnIndex is out of range", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1")];
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 5;
    focus.focusedCardIndex = 2;
    focus.saveCurrentCardIndex();

    expect(focus.lastFocusedCardByColumn).toEqual({});
  });

  it("restoreCardIndex applies a saved index when it fits the card list", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1")];
    data.cardsByColumn = {
      "col-x": [makeCard("c1", "col-x"), makeCard("c2", "col-x"), makeCard("c3", "col-x")],
    };
    const focus = new FocusManager(data);

    focus.lastFocusedCardByColumn["col-x"] = 2;
    focus.focusedColumnIndex = 0;
    focus.restoreCardIndex();

    expect(focus.focusedCardIndex).toBe(2);
  });

  it("restoreCardIndex falls back to the last card when no saved index exists", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1")];
    data.cardsByColumn = {
      "col-x": [makeCard("c1", "col-x"), makeCard("c2", "col-x")],
    };
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 0;
    focus.restoreCardIndex();

    expect(focus.focusedCardIndex).toBe(1);
  });

  it("restoreCardIndex falls back to 0 when the column has no cards", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1")];
    data.cardsByColumn = { "col-x": [] };
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 0;
    focus.focusedCardIndex = 7;
    focus.restoreCardIndex();

    expect(focus.focusedCardIndex).toBe(0);
  });

  it("restoreCardIndex is a no-op when focusedColumnIndex is out of range", () => {
    const data = new DeckData();
    data.columns = [];
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 0;
    focus.focusedCardIndex = 3;
    focus.restoreCardIndex();

    expect(focus.focusedCardIndex).toBe(3);
  });

  it("startEdit sets the editing card id and switches to edit mode", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);

    focus.startEdit("card-7");

    expect(focus.editingCardId).toBe("card-7");
    expect(focus.focusMode).toBe("edit");
  });

  it("exitEdit clears editing id and returns to card mode", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.startEdit("card-7");

    focus.exitEdit();

    expect(focus.editingCardId).toBeNull();
    expect(focus.focusMode).toBe("card");
  });

  it("exitEdit restores the focus remembered before a discarded new card", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    data.columns = [makeColumn("col-1", "deck-1")];
    const existing = [makeCard("a", "col-1"), makeCard("b", "col-1")];
    data.cardsByColumn = { "col-1": [...existing, makeCard("new", "col-1")] };
    focus.focusedCardIndex = 0;
    focus.rememberFocusBeforeNewCard("new", "column", "a");
    focus.focusedCardIndex = 2;
    focus.startEdit("new");
    data.cardsByColumn = { "col-1": existing };

    focus.exitEdit();

    expect(focus.focusMode).toBe("column");
    expect(focus.focusedCardIndex).toBe(0);
  });

  it("exitEdit keeps a focus the user moved to while editing a discarded new card", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    data.columns = [makeColumn("col-1", "deck-1")];
    data.cardsByColumn = {
      "col-1": [makeCard("a", "col-1"), makeCard("new", "col-1"), makeCard("x", "col-1")],
    };
    focus.rememberFocusBeforeNewCard("new", "card", "a");
    focus.focusedCardIndex = 1;
    focus.startEdit("new");
    // The user clicks card "x"; then the empty new card is discarded.
    focus.handleFocusCard(0, 2);
    data.aroundBoardChange!(() => {
      data.cardsByColumn = { "col-1": [makeCard("a", "col-1"), makeCard("x", "col-1")] };
    }, false);

    focus.exitEdit();

    expect(focus.focusMode).toBe("card");
    expect(focus.focusedCardIndex).toBe(1);
  });

  it("exitEdit keeps focus on a new card that was saved", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    data.columns = [makeColumn("col-1", "deck-1")];
    data.cardsByColumn = { "col-1": [makeCard("a", "col-1"), makeCard("new", "col-1")] };
    focus.rememberFocusBeforeNewCard("new", "card", "a");
    focus.focusedCardIndex = 1;
    focus.startEdit("new");

    focus.exitEdit();

    expect(focus.focusMode).toBe("card");
    expect(focus.focusedCardIndex).toBe(1);
  });

  it("openPalette captures previousFocusMode and switches to command mode", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.focusMode = "card";

    focus.openPalette("deck");

    expect(focus.activePalette).toBe("deck");
    expect(focus.focusMode).toBe("command");
    expect(focus.previousFocusMode).toBe("card");
  });

  it("openPalette from command mode switches the palette but keeps the mode to return to", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.focusMode = "card";
    focus.openPalette("deck");
    expect(focus.activePalette).toBe("deck");

    focus.openPalette("trash");

    expect(focus.activePalette).toBe("trash");
    expect(focus.previousFocusMode).toBe("card");
  });

  it("openPalette closes the cheatsheet when opening a palette", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.showCheatsheet = true;
    focus.focusMode = "column";

    focus.openPalette("command");

    expect(focus.showCheatsheet).toBe(false);
  });

  it("closePalette restores previousFocusMode and clears the palette", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.focusMode = "card";
    focus.openPalette("command");

    focus.closePalette();

    expect(focus.activePalette).toBeNull();
    expect(focus.focusMode).toBe("card");
  });

  it("handleFocusColumn saves the current card index when switching columns", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1"), makeColumn("col-y", "deck-1")];
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 0;
    focus.focusedCardIndex = 3;
    focus.handleFocusColumn(1);

    expect(focus.lastFocusedCardByColumn["col-x"]).toBe(3);
    expect(focus.focusedColumnIndex).toBe(1);
    expect(focus.focusMode).toBe("column");
  });

  it("handleFocusColumn does not save when the column is unchanged", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1")];
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 0;
    focus.focusedCardIndex = 5;
    focus.handleFocusColumn(0);

    expect(focus.lastFocusedCardByColumn["col-x"]).toBeUndefined();
    expect(focus.focusMode).toBe("column");
  });

  it("handleFocusCard updates indices and saves when crossing columns", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1"), makeColumn("col-y", "deck-1")];
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 0;
    focus.focusedCardIndex = 2;
    focus.handleFocusCard(1, 4);

    expect(focus.lastFocusedCardByColumn["col-x"]).toBe(2);
    expect(focus.focusedColumnIndex).toBe(1);
    expect(focus.focusedCardIndex).toBe(4);
    expect(focus.focusMode).toBe("card");
  });

  it("handleFocusCard does not save when staying in the same column", () => {
    const data = new DeckData();
    data.columns = [makeColumn("col-x", "deck-1")];
    const focus = new FocusManager(data);

    focus.focusedColumnIndex = 0;
    focus.focusedCardIndex = 0;
    focus.handleFocusCard(0, 3);

    expect(focus.lastFocusedCardByColumn["col-x"]).toBeUndefined();
    expect(focus.focusedCardIndex).toBe(3);
    expect(focus.focusMode).toBe("card");
  });

  it("scrollToFocusedColumn invokes the registered callback with focusedColumnIndex", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    const calls: number[] = [];
    focus.onScrollToColumn = (i) => calls.push(i);

    focus.focusedColumnIndex = 3;
    focus.scrollToFocusedColumn();

    expect(calls).toEqual([3]);
  });

  it("scrollToFocusedColumn is a no-op when no callback is registered", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);

    expect(() => focus.scrollToFocusedColumn()).not.toThrow();
  });

  it("setCurrentDeck is a no-op when called with the already-active deck", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.focusedColumnIndex = 4;

    focus.setCurrentDeck("deck-1");

    // No reset to defaults — state is preserved.
    expect(focus.focusedColumnIndex).toBe(4);
  });

  it("setCurrentDeck(null) clears state and skips persistence loading", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.focusedColumnIndex = 5;
    focus.lastFocusedCardByColumn["col"] = 9;

    focus.setCurrentDeck(null);

    expect(focus.focusedColumnIndex).toBe(0);
    expect(focus.focusedCardIndex).toBe(0);
    expect(focus.lastFocusedCardByColumn).toEqual({});
  });

  it("persistCurrent does nothing when no current deck is set", () => {
    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.focusedColumnIndex = 2;

    focus.persistCurrent();

    expect(localStorage).toHaveLength(0);
  });

  it("clampToLoadedDeck resets focus when the deck has no columns", () => {
    const data = new DeckData();
    data.columns = [];
    const focus = new FocusManager(data);
    focus.setCurrentDeck("deck-1");
    focus.focusedColumnIndex = 5;
    focus.focusedCardIndex = 7;

    focus.clampToLoadedDeck();

    expect(focus.focusedColumnIndex).toBe(0);
    expect(focus.focusedCardIndex).toBe(0);
    expect(focus.focusMode).toBe("column");
  });

  it("loadState ignores entries with negative focusedColumnIndex and non-object cards", () => {
    localStorage.setItem(
      focusKey("bad-shape"),
      JSON.stringify({
        focusedColumnIndex: -3,
        lastFocusedCardByColumn: "not-an-object",
        focusMode: "card",
      }),
    );

    const data = new DeckData();
    const focus = new FocusManager(data);
    focus.setCurrentDeck("bad-shape");

    expect(focus.focusedColumnIndex).toBe(0);
    expect(focus.lastFocusedCardByColumn).toEqual({});
  });

});
