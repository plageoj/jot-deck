import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RestoreStep, RestoreStepsResult } from "#lib/types.ts";
import { makeCard, makeColumn, makeDeck } from "./__fixtures__/models";
import { deckState as state, mockBackend, seedSingleDeck } from "./__fixtures__/deckDataBackend";

// DeckData's side of the Activity view: restores as undo steps, and the mark
// on externally rewritten cards.

vi.mock("#lib/db/index.ts", async () => {
  const { mockBackend } = await import("./__fixtures__/deckDataBackend");
  return { getDatabase: async () => mockBackend, isTauri: () => false };
});

const { DeckData } = await import("./deckData.svelte");
const { FocusManager } = await import("./focusManager.svelte");

const readSnapshot = mockBackend.getDeckSnapshot;

const step = (kind: string): RestoreStep => ({ kind });

describe("DeckData activity", () => {
  let data: InstanceType<typeof DeckData>;
  const restoreChanges = vi.fn();
  const applyRestoreSteps = vi.fn();
  const listActivity = vi.fn();

  beforeEach(async () => {
    seedSingleDeck();
    state.cardsByColumn = new Map([
      ["col-active", [makeCard("card-1", "col-active", { content: "text" })]],
    ]);
    restoreChanges.mockReset().mockResolvedValue({ results: [], undo: [step("undo")] });
    applyRestoreSteps.mockReset();
    listActivity.mockReset().mockResolvedValue({ changes: [], labels: {}, has_more: false });
    Object.assign(mockBackend, { restoreChanges, applyRestoreSteps, listActivity });
    data = new DeckData();
    await data.init();
  });

  afterEach(() => {
    delete mockBackend.restoreChanges;
    delete mockBackend.applyRestoreSteps;
    delete mockBackend.listActivity;
    mockBackend.getDeckSnapshot = readSnapshot;
  });

  const applied = (inverse: RestoreStep[], skipped = 0): RestoreStepsResult => ({
    status: "applied",
    inverse,
    skipped,
  });

  it("lists the current deck's activity", async () => {
    await data.listActivity("card-1", 500);
    expect(listActivity).toHaveBeenCalledWith("deck-1", "card-1", 500);
    data.currentDeck = null;
    expect((await data.listActivity(null, 500)).changes).toEqual([]);
    expect(listActivity).toHaveBeenCalledTimes(1);
  });

  it("undoes and redoes a restore with the steps the previous direction left", async () => {
    await data.restoreChanges(["c1"], { content: "now" });
    expect(restoreChanges).toHaveBeenCalledWith(["c1"], { content: "now" });

    applyRestoreSteps.mockResolvedValueOnce(applied([step("redo")]));
    await data.history.undo();
    expect(applyRestoreSteps).toHaveBeenLastCalledWith([step("undo")]);

    applyRestoreSteps.mockResolvedValueOnce(applied([step("undo again")]));
    await data.history.redo();
    expect(applyRestoreSteps).toHaveBeenLastCalledWith([step("redo")]);
    expect(data.history.canUndo).toBe(true);
    expect(data.error).toBeNull();
  });

  it("records nothing when nothing was restored", async () => {
    restoreChanges.mockResolvedValue({ results: [], undo: [] });
    await data.restoreChanges(["c1"]);
    expect(data.history.canUndo).toBe(false);
  });

  it("keeps the step while a card is occupied", async () => {
    await data.restoreChanges(["c1"]);
    applyRestoreSteps.mockResolvedValueOnce({ status: "locked" });
    await expect(data.history.undo()).rejects.toThrow("being edited or streamed");
    expect(data.history.canUndo).toBe(true);
  });

  it("drops the step when nothing of it can be undone any more", async () => {
    await data.restoreChanges(["c1"]);
    applyRestoreSteps.mockResolvedValueOnce(applied([], 1));
    await expect(data.history.undo()).rejects.toThrow("changed or deleted since");
    expect(data.history.canUndo).toBe(false);
    expect(data.history.canRedo).toBe(false);
  });

  it("reports a partial undo and keeps the rest redoable", async () => {
    await data.restoreChanges(["c1", "c2", "c3"]);
    applyRestoreSteps.mockResolvedValueOnce(applied([step("redo")], 2));
    await data.history.undo();
    expect(data.error).toContain("2 of the restored changes were left as they are");
    expect(data.history.canRedo).toBe(true);
  });

  it("runs one restore at a time, undo included", async () => {
    let finish = (_report: unknown) => {};
    restoreChanges.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const first = data.restoreChanges(["c1"]);
    expect(data.restoring).toBe(true);
    await expect(data.restoreChanges(["c2"])).rejects.toThrow("still running");
    finish({ results: [], undo: [step("undo")] });
    await first;
    expect(data.restoring).toBe(false);

    applyRestoreSteps.mockRejectedValueOnce(new Error("db"));
    const undo = data.history.undo();
    expect(data.restoring).toBe(true);
    await expect(undo).rejects.toThrow("db");
    expect(data.restoring).toBe(false);
  });

  it("keeps focus on its card while a restore changes the board below the palette", async () => {
    const focus = new FocusManager(data);
    focus.handleFocusCard(0, 0);
    focus.openActivity();
    const cards = ["back", "card-1"].map((id) => makeCard(id, "col-active", { content: id }));
    state.cardsByColumn.set("col-active", cards);
    await data.restoreChanges(["c1"]);
    expect(focus.focusedCardIndex).toBe(1);
    focus.closePalette();
    expect(focus.focusMode).toBe("card");

    // Undoing it removes the card that focus is on by then.
    focus.handleFocusCard(0, 0);
    state.cardsByColumn.set("col-active", [cards[1]]);
    applyRestoreSteps.mockResolvedValueOnce(applied([step("redo")]));
    await data.history.undo();
    expect([focus.focusedCardIndex, focus.focusMode]).toEqual([0, "card"]);
  });

  it("names cards and columns on the board", () => {
    expect(data.boardLabel("card-1")).toBe("text");
    expect(data.boardLabel("col-active")).toBe("col-active-name");
    expect(data.boardLabel("elsewhere")).toBeNull();
  });

  it("remembers the content of rewritten cards until the next deck", async () => {
    mockBackend.getDeckSnapshot = async (deckId) => ({
      columns: [makeColumn("col-x", deckId)],
      cardsByColumn: {
        "col-x": [
          makeCard("r", "col-x", { content: "agent" }),
          makeCard("plain", "col-x", { content: "mine" }),
        ],
      },
      tags: [],
      rewrittenCardIds: ["r"],
    });
    await data.refreshDeck();
    expect(data.rewrittenContent).toEqual({ r: "agent" });

    mockBackend.getDeckSnapshot = readSnapshot;
    await data.selectDeck(makeDeck("deck-2"));
    expect(data.rewrittenContent).toEqual({});
  });
});
