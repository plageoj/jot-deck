import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DeckData } from "#lib/deckData.svelte.ts";
import type { FocusManager } from "#lib/focusManager.svelte.ts";
import type { OpenDeck } from "./deckSwitch";
import { makeCard, makeColumn, makeDeck } from "./__fixtures__/models";
import { boardState } from "./__fixtures__/boardBackend";
import { setupBoard } from "./__fixtures__/boardHarness";
import { threeColumnBoard } from "./__fixtures__/boards";
import { updaterStore } from "./updater.svelte";
import { setKeybindingOverrides } from "./keybindings";

// ActionDispatcher owns key interpretation, mode-dependent routing, palette
// command dispatch, and the public dispatch entry points. The semantic
// operations it routes to are covered by:
// - boardActionExecutors.{navigation,cards,columns}.test.ts
// - actionDispatchHelpers.test.ts (global actions)
// The integration tests here verify the wiring through the public entry points.

vi.mock("#lib/db/index.ts", async () => {
  const { mockBackend } = await import("./__fixtures__/boardBackend");
  return { getDatabase: async () => mockBackend };
});

const { ActionDispatcher } = await import("./actionDispatcher.svelte");

async function flushPromises() {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

function makeKeyEvent(opts: {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  target?: HTMLElement;
}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: opts.key,
    ctrlKey: opts.ctrl ?? false,
    shiftKey: opts.shift ?? false,
    altKey: opts.alt ?? false,
    cancelable: true,
  });
  Object.defineProperty(event, "target", {
    value: opts.target ?? document.body,
  });
  return event;
}

describe("ActionDispatcher with no columns loaded", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await setupBoard());
    dispatcher = new ActionDispatcher(data, focus);
  });

  it("opens the deck palette via Ctrl+P even when no columns exist", () => {
    const event = makeKeyEvent({ key: "p", ctrl: true });
    dispatcher.handleKeydown(event);

    expect(focus.activePalette).toBe("deck");
    expect(event.defaultPrevented).toBe(true);
  });

  it("opens settings via Ctrl+, even when no columns exist", () => {
    const event = makeKeyEvent({ key: ",", ctrl: true });
    dispatcher.handleKeydown(event);

    expect(focus.showSettings).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("opens the command palette via Ctrl+Shift+P when no columns exist", () => {
    const event = makeKeyEvent({ key: "P", ctrl: true, shift: true });
    dispatcher.handleKeydown(event);

    expect(focus.activePalette).toBe("command");
    expect(event.defaultPrevented).toBe(true);
  });

  it("renames the deck with `R` when no columns exist", async () => {
    const renameDeck = vi.fn();
    dispatcher.onRenameDeck = renameDeck;
    const event = makeKeyEvent({ key: "R", shift: true });
    dispatcher.handleKeydown(event);
    await flushPromises();

    expect(renameDeck).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it("runs a multi-key renameDeck remap when no columns exist", async () => {
    setKeybindingOverrides({}, [
      { sequence: "zz", action: "renameDeck", modes: ["column"], description: "Rename deck" },
    ]);
    try {
      const renameDeck = vi.fn();
      dispatcher.onRenameDeck = renameDeck;
      const first = makeKeyEvent({ key: "z" });
      dispatcher.handleKeydown(first);
      expect(first.defaultPrevented).toBe(true);
      expect(renameDeck).not.toHaveBeenCalled();

      dispatcher.handleKeydown(makeKeyEvent({ key: "z" }));
      await flushPromises();
      expect(renameDeck).toHaveBeenCalledOnce();
    } finally {
      setKeybindingOverrides({});
    }
  });

  it("creates a column with `c` when no columns exist", async () => {
    const event = makeKeyEvent({ key: "c" });
    dispatcher.handleKeydown(event);

    await flushPromises();

    expect(boardState.createColumnCalls).toHaveLength(1);
    expect(boardState.createColumnCalls[0]).toEqual({ deck_id: "deck-1", position: 0 });
    expect(event.defaultPrevented).toBe(true);
  });

  it("pops the undo stack via `u` when no columns exist", async () => {
    const undo = vi.fn(async () => {});
    data.history.push({ undo, redo: async () => {} });

    const event = makeKeyEvent({ key: "u" });
    dispatcher.handleKeydown(event);

    await flushPromises();

    expect(undo).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it("shows the reason when an undo is refused", async () => {
    // Tauri commands reject with a plain object, not an Error.
    data.history.push({
      undo: () => Promise.reject({ message: "card is gone" }),
      redo: async () => {},
    });

    dispatcher.handleKeydown(makeKeyEvent({ key: "u" }));
    await flushPromises();

    expect(data.error).toBe("Failed to undo: card is gone");
  });

  it("pops the redo stack via `Ctrl+r` when no columns exist", async () => {
    const redo = vi.fn(async () => {});
    data.history.push({ undo: async () => {}, redo });
    await data.history.undo();

    const event = makeKeyEvent({ key: "r", ctrl: true });
    dispatcher.handleKeydown(event);

    await flushPromises();

    expect(redo).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it("ignores non-whitelisted column keys when no columns exist", () => {
    // `h` (moveLeft) has nothing to act on without columns.
    const event = makeKeyEvent({ key: "h" });
    dispatcher.handleKeydown(event);

    expect(focus.activePalette).toBeNull();
    expect(boardState.createColumnCalls).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
  });

  it("ignores keys with no key representation (modifier-only) when no columns exist", () => {
    const event = makeKeyEvent({ key: "Shift" });
    dispatcher.handleKeydown(event);

    expect(focus.activePalette).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });

  it("ignores input field keypresses regardless of column state", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    const event = makeKeyEvent({ key: "c", target: input });

    dispatcher.handleKeydown(event);

    expect(boardState.createColumnCalls).toEqual([]);
    expect(event.defaultPrevented).toBe(false);
    input.remove();
  });

  it("Escape with active tag filter clears it before evaluating column whitelist", () => {
    data.activeTagFilter = "todo";
    const event = makeKeyEvent({ key: "Escape" });

    dispatcher.handleKeydown(event);

    expect(data.activeTagFilter).toBeNull();
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("ActionDispatcher.selectDeckFromPalette", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await setupBoard({
      decks: [makeDeck("deck-A"), makeDeck("deck-B")],
    }));
    focus.openPalette("deck");
    dispatcher = new ActionDispatcher(data, focus);
  });

  it("selects a different deck and closes the palette", () => {
    dispatcher.selectDeckFromPalette("deck-B");

    expect(focus.activePalette).toBeNull();
    expect(data.currentDeck?.id).toBe("deck-B");
  });

  it("does not call selectDeck when target deck equals current", () => {
    const spy = vi.spyOn(data, "selectDeck");

    dispatcher.selectDeckFromPalette("deck-A");

    expect(focus.activePalette).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("reports deck selection failures through the data error state", async () => {
    vi.spyOn(data, "selectDeck").mockRejectedValue(new Error("deck load failed"));

    dispatcher.selectDeckFromPalette("deck-B");

    await vi.waitFor(() => {
      expect(data.error).toBe("Failed to execute action: Error: deck load failed");
    });
  });

  it("does not change anything when deckId is unknown", () => {
    const before = data.currentDeck?.id;
    const spy = vi.spyOn(data, "selectDeck");

    dispatcher.selectDeckFromPalette("does-not-exist");

    expect(spy).not.toHaveBeenCalled();
    expect(data.currentDeck?.id).toBe(before);
  });
});

describe("ActionDispatcher.executeAction global routing", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await setupBoard());
    dispatcher = new ActionDispatcher(data, focus);
  });

  it("routes global actions before focus-mode routing", async () => {
    focus.focusMode = "card";
    await dispatcher.executeAction("showTrashPalette");
    expect(focus.activePalette).toBe("trash");
  });

  it("routes checkForUpdates to open the About dialog and trigger a check", async () => {
    const spy = vi.spyOn(updaterStore, "check");
    try {
      await dispatcher.executeAction("checkForUpdates");
      expect(focus.showAbout).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("Ctrl+, in card mode opens settings via the global keydown handler", () => {
    focus.focusMode = "card";
    const event = makeKeyEvent({ key: ",", ctrl: true });
    dispatcher.handleKeydown(event);

    expect(focus.showSettings).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("handleKeydown is a no-op while the settings dialog is open", () => {
    focus.showSettings = true;
    // Even a normally-bound key should not fire while settings owns input.
    const event = makeKeyEvent({ key: "c" });
    dispatcher.handleKeydown(event);

    expect(boardState.createColumnCalls).toEqual([]);
    expect(focus.activePalette).toBeNull();
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("ActionDispatcher board operation routing", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await threeColumnBoard());
    focus.focusMode = "column";
    focus.focusedColumnIndex = 1;
    dispatcher = new ActionDispatcher(data, focus);
  });

  it("routes actions to column operations in column focus", async () => {
    await dispatcher.executeAction("deleteCard");
    await dispatcher.executeAction("deleteColumn");

    expect(boardState.deleteCardCalls).toEqual([]);
    expect(boardState.deleteColumnCalls).toEqual(["col-1"]);
  });

  it("routes actions to card operations in card focus", async () => {
    focus.focusMode = "card";
    focus.focusedCardIndex = 0;

    await dispatcher.executeAction("deleteColumn");
    await dispatcher.executeAction("deleteCard");

    expect(boardState.deleteColumnCalls).toEqual([]);
    expect(boardState.deleteCardCalls).toEqual(["c-1-a"]);
  });

  it("uses UI callbacks assigned after construction", async () => {
    const startEdit = vi.fn();
    const renameColumn = vi.fn();
    dispatcher.onStartEdit = startEdit;
    dispatcher.onRenameColumn = renameColumn;

    await dispatcher.executeAction("createCard");
    focus.focusMode = "column";
    await dispatcher.executeAction("renameColumn");

    expect(startEdit).toHaveBeenCalledWith("created-card-1");
    expect(renameColumn).toHaveBeenCalledOnce();
  });

  it("reports a failed edit-start callback through the data error state", async () => {
    focus.focusMode = "card";
    focus.focusedCardIndex = 0;
    dispatcher.onStartEdit = () => Promise.reject(new Error("lock held"));

    await dispatcher.executeAction("startEdit");

    await vi.waitFor(() => {
      expect(data.error).toBe("Failed to execute action: Error: lock held");
    });
  });

  it("createColumn after an undo that shrank the board appends at the end", async () => {
    // The clamp itself is covered in actionDispatchHelpers.test.ts; this checks
    // the next createColumn uses the clamped index (issue #81).
    focus.focusedColumnIndex = 2;
    data.history.push({
      undo: async () => {
        data.columns = data.columns.slice(0, 2);
      },
      redo: async () => {},
    });

    await dispatcher.executeAction("undo");
    await dispatcher.executeColumnAction("createColumn");
    expect(boardState.createColumnCalls[0].position).toBe(2);
  });
});

describe("ActionDispatcher.executeCommand", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await setupBoard());
    focus.openPalette("command");
    dispatcher = new ActionDispatcher(data, focus);
  });

  it("closes the palette before running the command", async () => {
    expect(focus.activePalette).toBe("command");
    await dispatcher.executeCommand("showShortcuts");
    expect(focus.activePalette).toBeNull();
    expect(focus.showCheatsheet).toBe(true);
  });

  it("starts the tutorial through its callback", () => {
    const onStartTutorial = vi.fn();
    dispatcher.onStartTutorial = onStartTutorial;
    dispatcher.executeCommand("startTutorial");
    expect(onStartTutorial).toHaveBeenCalledOnce();
  });

  it("newDeck delegates to data.createDeck", async () => {
    await dispatcher.executeCommand("newDeck");
    expect(boardState.createDeckCalls).toBe(1);
  });

  it.each(["newDeck", "restoreOnboarding"])(
    "%s leaves it to the page when to create and to open the deck",
    async (action) => {
      const current = data.currentDeck;
      const onSwitchDeck = vi.fn(async (_open: OpenDeck) => {});
      dispatcher.onSwitchDeck = onSwitchDeck;
      dispatcher.executeCommand(action);
      await flushPromises();
      expect(boardState.createDeckCalls).toBe(0);
      const [open] = onSwitchDeck.mock.calls[0];
      await open(async () => false);
      expect(boardState.createDeckCalls).toBe(1);
      expect(data.decks).toHaveLength(2);
      expect(data.currentDeck?.id).toBe(current?.id);
      await open(async () => true);
      expect(data.currentDeck?.id).not.toBe(current?.id);
    },
  );

  it("restoreOnboarding rebuilds the Getting Started deck and closes the palette", async () => {
    await dispatcher.executeCommand("restoreOnboarding");
    await flushPromises();
    expect(boardState.createDeckCalls).toBe(1);
    expect(focus.activePalette).toBeNull();
  });

  it("showDeckPalette reopens the deck palette", async () => {
    await dispatcher.executeCommand("showDeckPalette");
    expect(focus.activePalette).toBe("deck");
  });

  it("renameDeck triggers the onRenameDeck callback", () => {
    const calls: number[] = [];
    dispatcher.onRenameDeck = () => calls.push(1);
    dispatcher.executeCommand("renameDeck");
    expect(calls).toEqual([1]);
  });

  it("deleteDeck triggers the onDeleteDeck callback", () => {
    const calls: number[] = [];
    dispatcher.onDeleteDeck = () => calls.push(1);
    dispatcher.executeCommand("deleteDeck");
    expect(calls).toEqual([1]);
  });

  it("renameColumn triggers the onRenameColumn callback", () => {
    const calls: number[] = [];
    dispatcher.onRenameColumn = () => calls.push(1);
    dispatcher.executeCommand("renameColumn");
    expect(calls).toEqual([1]);
  });

  it("deleteColumn triggers the onDeleteColumn callback", () => {
    const calls: number[] = [];
    dispatcher.onDeleteColumn = () => calls.push(1);
    dispatcher.executeCommand("deleteColumn");
    expect(calls).toEqual([1]);
  });

  it("createColumn inserts to the right of the focused column and focuses it", async () => {
    boardState.columns = [makeColumn("col-0", "deck-1", { position: 0 })];
    data.columns = [...boardState.columns];
    focus.focusedColumnIndex = 0;
    focus.previousFocusMode = "card";
    const scrolledIndices: number[] = [];
    focus.onScrollToColumn = (index) => scrolledIndices.push(index);
    await dispatcher.executeCommand("createColumn");
    await vi.waitFor(() => {
      expect(data.columns[focus.focusedColumnIndex]?.id).toBe("created-1");
    });
    expect(boardState.createColumnCalls).toEqual([{ deck_id: "deck-1", position: 1 }]);
    expect(focus.focusMode).toBe("column");
    expect(scrolledIndices).toEqual([1]);
  });

  it("default branch forwards unknown actions through executeAction", async () => {
    await dispatcher.executeCommand("openTagFilter");
    expect(focus.activePalette).toBe("tag");
  });
});

describe("ActionDispatcher jumpToColumn (via executeAction)", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await threeColumnBoard());
    focus.focusMode = "column";
    focus.focusedColumnIndex = 0;
    dispatcher = new ActionDispatcher(data, focus);
  });

  it("ignores jumps to out-of-range indices", async () => {
    await dispatcher.executeAction("jumpToColumn:9");
    expect(focus.focusedColumnIndex).toBe(0);
  });

  it("ignores jumps to the already-focused column", async () => {
    const before = focus.focusedColumnIndex;
    await dispatcher.executeAction("jumpToColumn:0");
    expect(focus.focusedColumnIndex).toBe(before);
  });

  it("jumps to a target column in column mode", async () => {
    await dispatcher.executeAction("jumpToColumn:2");
    expect(focus.focusedColumnIndex).toBe(2);
  });

  it("jumps to a target column in card mode and falls back to column mode for empty columns", async () => {
    focus.focusMode = "card";
    focus.focusedCardIndex = 0;
    await dispatcher.executeAction("jumpToColumn:2"); // col-2 is empty
    expect(focus.focusedColumnIndex).toBe(2);
    expect(focus.focusMode).toBe("column");
  });

  it("ignores jumps with no parameter", async () => {
    const before = focus.focusedColumnIndex;
    await dispatcher.executeAction("jumpToColumn");
    expect(focus.focusedColumnIndex).toBe(before);
  });
});

describe("ActionDispatcher.selectColumnFromPalette", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await setupBoard({
      columns: [
        makeColumn("col-0", "deck-1", { position: 0 }),
        makeColumn("col-1", "deck-1", { position: 1 }),
      ],
      cards: {
        "col-0": [makeCard("c-0-a", "col-0")],
        "col-1": [],
      },
    }));
    focus.focusMode = "card";
    focus.focusedColumnIndex = 0;
    focus.focusedCardIndex = 0;
    focus.openPalette("column");
    dispatcher = new ActionDispatcher(data, focus);
  });

  it("switches to the selected column and downgrades to column mode if empty", () => {
    dispatcher.selectColumnFromPalette(1);
    expect(focus.activePalette).toBeNull();
    expect(focus.focusedColumnIndex).toBe(1);
    expect(focus.focusMode).toBe("column"); // col-1 has no cards
  });

  it("is a no-op when the same column is selected", () => {
    dispatcher.selectColumnFromPalette(0);
    expect(focus.focusedColumnIndex).toBe(0);
  });
});

describe("ActionDispatcher destroy", () => {
  it("destroy drops a pending key sequence", async () => {
    const { data, focus } = await threeColumnBoard();
    const dispatcher = new ActionDispatcher(data, focus);
    focus.focusMode = "column";

    dispatcher.handleKeydown(makeKeyEvent({ key: "d" }));
    dispatcher.destroy();
    dispatcher.handleKeydown(makeKeyEvent({ key: "d" }));
    await flushPromises();

    expect(boardState.deleteColumnCalls).toEqual([]);
  });
});

describe("ActionDispatcher.handleKeydown routing", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await setupBoard({
      columns: [
        makeColumn("col-0", "deck-1", { position: 0 }),
        makeColumn("col-1", "deck-1", { position: 1 }),
      ],
      cards: {
        "col-0": [makeCard("c-0-a", "col-0")],
        "col-1": [makeCard("c-1-a", "col-1")],
      },
    }));
    focus.focusMode = "column";
    focus.focusedColumnIndex = 0;
    dispatcher = new ActionDispatcher(data, focus);
  });

  it.each([
    [true, false, 0],
    [false, true, 1],
  ])("with ignoresHistoryKeys %s, takes Alt+Right: %s", async (ignores, isTaken, column) => {
    dispatcher.ignoresHistoryKeys = ignores;
    const event = makeKeyEvent({ key: "ArrowRight", alt: true });
    dispatcher.handleKeydown(event);
    await flushPromises();
    expect(event.defaultPrevented).toBe(isTaken);
    expect(focus.focusedColumnIndex).toBe(column);
  });

  it.each(["column", "card"] as const)("renames the deck with `R` in %s focus", async (mode) => {
    focus.focusMode = mode;
    focus.focusedCardIndex = 0;
    const renameDeck = vi.fn();
    const renameColumn = vi.fn();
    dispatcher.onRenameDeck = renameDeck;
    dispatcher.onRenameColumn = renameColumn;

    const event = makeKeyEvent({ key: "R", shift: true });
    dispatcher.handleKeydown(event);
    await flushPromises();

    expect(event.defaultPrevented).toBe(true);
    expect(renameDeck).toHaveBeenCalledOnce();
    expect(renameColumn).not.toHaveBeenCalled();
  });

  it.each([
    ["r", "column"],
    ["r", "card"],
    ["F2", "column"],
    ["F2", "card"],
  ] as const)("renames the column with `%s` in %s focus", async (key, mode) => {
    focus.focusMode = mode;
    focus.focusedCardIndex = 0;
    const renameDeck = vi.fn();
    const renameColumn = vi.fn();
    dispatcher.onRenameDeck = renameDeck;
    dispatcher.onRenameColumn = renameColumn;

    const event = makeKeyEvent({ key });
    dispatcher.handleKeydown(event);
    await flushPromises();

    expect(event.defaultPrevented).toBe(true);
    expect(renameColumn).toHaveBeenCalledOnce();
    expect(renameDeck).not.toHaveBeenCalled();
  });

  it("does nothing while in edit mode", () => {
    focus.focusMode = "edit";
    const event = makeKeyEvent({ key: "j" });
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(false);
    expect(focus.focusMode).toBe("edit");
  });

  it("switches palettes when a palette trigger is pressed while one is open", () => {
    focus.focusMode = "card";
    focus.openPalette("deck"); // focusMode -> command
    const event = makeKeyEvent({ key: "P", ctrl: true, shift: true });
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(true);
    expect(focus.activePalette).toBe("command");

    focus.closePalette();
    expect(focus.focusMode).toBe("card");
  });

  it("ignores non-trigger keys while a palette is open", () => {
    focus.openPalette("deck");
    const event = makeKeyEvent({ key: "j" });
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("ignores modifier-only keys while a palette is open", () => {
    focus.openPalette("deck");
    const event = makeKeyEvent({ key: "Shift" });
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("closes the cheatsheet on Escape", () => {
    focus.showCheatsheet = true;
    const event = makeKeyEvent({ key: "Escape" });
    dispatcher.handleKeydown(event);
    expect(focus.showCheatsheet).toBe(false);
    expect(event.defaultPrevented).toBe(true);
  });

  it("ignores unrelated keys while the cheatsheet is open", () => {
    focus.showCheatsheet = true;
    const event = makeKeyEvent({ key: "a" });
    dispatcher.handleKeydown(event);
    expect(focus.showCheatsheet).toBe(true);
    expect(event.defaultPrevented).toBe(false);
  });

  it("opens the cheatsheet with ?", () => {
    const event = makeKeyEvent({ key: "?" });
    dispatcher.handleKeydown(event);
    expect(focus.showCheatsheet).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("opens the cheatsheet with Ctrl+/", () => {
    const event = makeKeyEvent({ key: "/", ctrl: true });
    dispatcher.handleKeydown(event);
    expect(focus.showCheatsheet).toBe(true);
    expect(event.defaultPrevented).toBe(true);
  });

  it("is a no-op while the keybindings dialog is open", () => {
    focus.showKeybindings = true;
    const event = makeKeyEvent({ key: "j" });
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("is a no-op while the about dialog is open", () => {
    focus.showAbout = true;
    const event = makeKeyEvent({ key: "j" });
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(false);
    expect(focus.focusMode).toBe("column");
  });

  it("is a no-op while the reporters dialog is open", () => {
    focus.showReporters = true;
    const event = makeKeyEvent({ key: "j" });
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(false);
    expect(focus.focusMode).toBe("column");
  });

  it("dispatches a bound action through the key processor", () => {
    const event = makeKeyEvent({ key: "j" }); // column mode: enterCardFocusFirst
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(true);
    expect(focus.focusMode).toBe("card");
  });

  it("swallows a valid multi-key prefix without acting", () => {
    const event = makeKeyEvent({ key: "d" }); // prefix for "dd"
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(true);
    expect(focus.focusMode).toBe("column");
  });

  it("ignores keys with no representation on the main path", () => {
    const event = makeKeyEvent({ key: "Shift" });
    dispatcher.handleKeydown(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("ActionDispatcher while the selected deck is not loaded", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  beforeEach(async () => {
    ({ data, focus } = await setupBoard({
      decks: [makeDeck("deck-1"), makeDeck("deck-2")],
      columns: [makeColumn("col-0", "deck-1")],
      cards: { "col-0": [] },
    }));
    // Simulate a failed switch to deck-2: selected, but nothing committed.
    data.currentDeck = data.decks[1];
    data.loadedDeckId = null;
    data.columns = [];
    data.cardsByColumn = {};
    data.deckLoadError = "Failed to load deck: Error: db gone";

    focus.focusMode = "column";
    dispatcher = new ActionDispatcher(data, focus);
  });

  it.each(["Enter", "r"])("%s on the failure view retries the load", async (key) => {
    const reload = vi.spyOn(data, "reloadDeck").mockResolvedValue(true);
    const event = makeKeyEvent({ key });

    dispatcher.handleKeydown(event);

    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it("Ctrl+r is not a retry (it stays redo, which is blocked)", async () => {
    const reload = vi.spyOn(data, "reloadDeck");
    const redo = vi.spyOn(data.history, "redo");

    dispatcher.handleKeydown(makeKeyEvent({ key: "r", ctrl: true }));
    await flushPromises();

    expect(reload).not.toHaveBeenCalled();
    expect(redo).not.toHaveBeenCalled();
  });

  it("does not retry with Enter while a switch is merely in progress", async () => {
    data.deckLoadError = null;
    const reload = vi.spyOn(data, "reloadDeck");

    dispatcher.handleKeydown(makeKeyEvent({ key: "Enter" }));
    await flushPromises();

    expect(reload).not.toHaveBeenCalled();
  });

  it("ignores board mutations such as creating a column or undo", async () => {
    const undo = vi.spyOn(data.history, "undo");

    dispatcher.handleKeydown(makeKeyEvent({ key: "c" }));
    dispatcher.handleKeydown(makeKeyEvent({ key: "u" }));
    await dispatcher.executeAction("createColumn");
    dispatcher.executeCommand("createColumn");
    await flushPromises();

    expect(boardState.createColumnCalls).toHaveLength(0);
    expect(undo).not.toHaveBeenCalled();
  });

  it("does not invoke column rename/delete callbacks from the palette", () => {
    const rename = vi.fn();
    const remove = vi.fn();
    dispatcher.onRenameColumn = rename;
    dispatcher.onDeleteColumn = remove;

    dispatcher.executeCommand("renameColumn");
    dispatcher.executeCommand("deleteColumn");

    expect(rename).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("still opens the deck palette", () => {
    dispatcher.handleKeydown(makeKeyEvent({ key: "p", ctrl: true }));
    expect(focus.activePalette).toBe("deck");
  });

  it("re-selecting the current deck from the palette retries it", () => {
    const select = vi.spyOn(data, "selectDeck").mockResolvedValue(true);

    dispatcher.selectDeckFromPalette("deck-2");

    expect(select).toHaveBeenCalledWith(data.decks[1]);
  });

  it("the Reload Deck command reloads the deck", async () => {
    const reload = vi.spyOn(data, "reloadDeck").mockResolvedValue(true);
    dispatcher.executeCommand("reloadDeck");
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  });
});

describe("ActionDispatcher while a restore is running", () => {
  it("ignores board keys until it is finished", async () => {
    const { data, focus } = await threeColumnBoard();
    const dispatcher = new ActionDispatcher(data, focus);
    data.restoring = true;
    dispatcher.handleKeydown(makeKeyEvent({ key: "p", ctrl: true }));
    expect(focus.activePalette).toBeNull();
    data.restoring = false;
    dispatcher.handleKeydown(makeKeyEvent({ key: "p", ctrl: true }));
    expect(focus.activePalette).toBe("deck");
  });
});

describe("ActionDispatcher.handlePaste", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;

  function paste(text: string, target: HTMLElement = document.body) {
    const event = {
      clipboardData: { getData: (type: string) => (type === "text/plain" ? text : "") },
      target,
      preventDefault: vi.fn(),
    };
    dispatcher.handlePaste(event as unknown as ClipboardEvent);
    return event;
  }

  beforeEach(async () => {
    ({ data, focus } = await threeColumnBoard());
    dispatcher = new ActionDispatcher(data, focus);
    focus.focusMode = "card";
    focus.focusedColumnIndex = 0;
    focus.focusedCardIndex = 0;
  });

  it("creates one card below the focused card from multi-line text", async () => {
    const event = paste("line 1\nline 2");
    await flushPromises();
    expect(event.preventDefault).toHaveBeenCalled();
    expect(boardState.createCardCalls).toHaveLength(1);
    expect(boardState.createCardCalls[0]).toMatchObject({
      column_id: "col-0",
      content: "line 1\nline 2",
      position: 1,
    });
  });

  it("ignores empty text (e.g. an image-only clipboard)", async () => {
    const event = paste("");
    await flushPromises();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(boardState.createCardCalls).toHaveLength(0);
  });

  it("ignores pastes outside card focus", async () => {
    focus.focusMode = "column";
    paste("text");
    await flushPromises();
    expect(boardState.createCardCalls).toHaveLength(0);
  });

  it("ignores a paste while a dialog is open", () => {
    const dialog = document.createElement("dialog");
    dialog.open = true;
    const button = dialog.appendChild(document.createElement("button"));
    document.body.append(dialog);
    try {
      expect(paste("text", button).preventDefault).not.toHaveBeenCalled();
    } finally {
      dialog.remove();
    }
  });

  it("leaves pastes into input fields alone", async () => {
    const event = paste("text", document.createElement("input"));
    await flushPromises();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(boardState.createCardCalls).toHaveLength(0);
  });
});
