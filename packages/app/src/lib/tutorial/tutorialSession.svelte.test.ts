import { flushSync } from "svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionDispatcher } from "#lib/actionDispatcher.svelte.ts";
import { boardState } from "#lib/__fixtures__/boardBackend.ts";
import { setupBoard } from "#lib/__fixtures__/boardHarness.ts";
import { threeColumnBoard, twoColumnBoard } from "#lib/__fixtures__/boards.ts";
import { makeCard, makeColumn, makeDeck } from "#lib/__fixtures__/models.ts";
import type { DeckData } from "#lib/deckData.svelte.ts";
import type { FocusManager } from "#lib/focusManager.svelte.ts";
import { takeBoardSnapshot } from "./boardSnapshot";
import { TUTORIAL_STEPS, type StepId } from "./steps";
import { TutorialSession } from "./tutorialSession.svelte";

vi.mock("#lib/db/index.ts", async () => {
  const { mockBackend } = await import("#lib/__fixtures__/boardBackend.ts");
  return { getDatabase: async () => mockBackend, isTauri: () => false };
});

let stop = () => {};
afterEach(() => stop());

/** A session on `step`, watching the board the way the coachmark does. */
function watch(
  { data, focus }: { data: DeckData; focus: FocusManager },
  step: StepId,
  options: { onStepChange?: (step: number) => void; onFinish?: () => void } = {},
) {
  const session = new TutorialSession({
    startStep: TUTORIAL_STEPS.findIndex((s) => s.id === step) + 1,
    cardContent: (id) => data.findCardContent(id),
    ...options,
  });
  data.onBoardEvent = (event) => session.handleEvent(event);
  stop = $effect.root(() => {
    $effect(() => {
      const snapshot = takeBoardSnapshot(data, focus);
      if (session.practiceCardId) data.findCardContent(session.practiceCardId);
      if (snapshot) session.observe(snapshot);
    });
  });
  flushSync();
  const actions = new ActionDispatcher(data, focus);
  return {
    session,
    /** Run a board action the way a key press does. */
    act: async (action: string) => {
      session.beginInput();
      await actions.executeAction(action);
      flushSync();
    },
  };
}

describe("TutorialSession movement steps", () => {
  it("completes on a column move made by any means", async () => {
    const board = await threeColumnBoard();
    board.focus.focusMode = "column";
    const { session, act } = watch(board, "moveColumns");
    await act("moveRight");
    expect(session.stepId).toBe("enterCards");

    session.back();
    board.focus.handleFocusColumn(0);
    flushSync();
    expect(session.stepId).toBe("enterCards");
  });

  it("does not take the focus change of a new or reordered column for a move", async () => {
    const board = await threeColumnBoard();
    board.focus.focusMode = "column";
    const { session, act } = watch(board, "moveColumns");
    await act("createColumn");
    expect(board.focus.focusedColumnIndex).toBe(1);
    expect(session.stepId).toBe("moveColumns");
    // The fake backend records a move without applying it.
    const [first, second, ...rest] = boardState.columns;
    boardState.columns = [second, first, ...rest];
    await act("reorderColumnRight");
    expect(session.stepId).toBe("moveColumns");
    await act("moveLeft");
    expect(session.stepId).toBe("enterCards");
  });

  it("does not take an external change for a move", async () => {
    const board = await threeColumnBoard();
    board.focus.focusMode = "column";
    board.focus.focusedColumnIndex = 2;
    const { session } = watch(board, "moveColumns");
    boardState.columns = boardState.columns.slice(0, 2);
    await board.data.refreshDeck();
    board.focus.clampToLoadedDeck();
    flushSync();
    expect(board.focus.focusedColumnIndex).toBe(1);
    expect(session.stepId).toBe("moveColumns");
  });

  it("does not take the focus restored on another deck for a move", async () => {
    const board = await threeColumnBoard();
    board.focus.focusMode = "column";
    const { session, act } = watch(board, "enterCards");
    session.beginInput();
    // Chosen here or, when the open deck was deleted elsewhere, by the app.
    await board.data.selectDeck(makeDeck("deck-2"));
    flushSync();
    // The page restores focus only after the columns are there.
    board.focus.handleFocusCard(0, 0);
    flushSync();
    expect(session.stepId).toBe("enterCards");
    await act("exitToColumn");
    await act("enterCardFocusFirst");
    expect(session.stepId).toBe("moveCards");
  });

  it("goes through entering, moving between and leaving cards", async () => {
    const board = await twoColumnBoard();
    board.focus.focusMode = "column";
    const { session, act } = watch(board, "enterCards");
    await act("moveRight");
    expect(session.stepId).toBe("enterCards");
    await act("moveLeft");
    await act("enterCardFocusFirst");
    expect(session.stepId).toBe("moveCards");
    // Another column's card is not a move between cards.
    await act("moveRight");
    await act("moveLeft");
    expect(session.stepId).toBe("moveCards");
    await act("moveDown");
    expect(session.stepId).toBe("createCard");
  });

  it("does not take a new card's focus for a move", async () => {
    const board = await twoColumnBoard();
    const { session, act } = watch(board, "moveCards");
    await act("createCardBelow");
    expect(board.focus.focusMode).toBe("edit");
    expect(session.stepId).toBe("moveCards");
  });

  it("completes leaving a card only on stepping out", async () => {
    const board = await threeColumnBoard();
    board.focus.focusedColumnIndex = 1;
    const { session, act } = watch(board, "leaveCard");
    // Moving to an empty column and deleting the last card end in column focus.
    await act("moveRight");
    expect(board.focus.focusMode).toBe("column");
    expect(session.stepId).toBe("leaveCard");
    await act("moveLeft");
    await act("enterCardFocusFirst");
    await act("deleteCard");
    expect(board.focus.focusMode).toBe("column");
    expect(session.stepId).toBe("leaveCard");
    await act("moveLeft");
    await act("enterCardFocusFirst");
    await act("exitToColumn");
    expect(session.stepId).toBe("manageColumns");
  });

  it("does not take an external write to another column for stepping out", async () => {
    const board = await threeColumnBoard();
    board.focus.focusMode = "card";
    const { session, act } = watch(board, "leaveCard");
    session.beginInput();
    boardState.cardsByColumn.set("col-1", [
      makeCard("c-1-a", "col-1"),
      makeCard("external", "col-1"),
    ]);
    await board.data.refreshDeck();
    flushSync();
    board.focus.clampToLoadedDeck();
    flushSync();
    expect(board.focus.focusMode).toBe("column");
    expect(session.stepId).toBe("leaveCard");
    await act("enterCardFocusFirst");
    await act("exitToColumn");
    expect(session.stepId).toBe("manageColumns");
  });

  it("waits while a palette is open and counts a move made with it", async () => {
    const board = await threeColumnBoard();
    board.focus.focusMode = "column";
    const { session } = watch(board, "moveColumns");
    board.focus.openPalette("column");
    flushSync();
    expect(session.stepId).toBe("moveColumns");
    session.beginInput();
    board.focus.closePalette();
    board.focus.focusedColumnIndex = 2;
    flushSync();
    expect(session.stepId).toBe("enterCards");
  });
});

describe("TutorialSession practice card", () => {
  let board: Awaited<ReturnType<typeof setupBoard>>;
  beforeEach(async () => {
    board = await twoColumnBoard();
  });

  it("tracks the card created in the step, then waits for it to be saved", async () => {
    const { session, act } = watch(board, "createCard");
    await act("createCardBelow");
    const id = session.practiceCardId;
    expect(id).toBe("created-card-1");
    expect(session.stepId).toBe("saveCard");

    session.handleEvent({ type: "cardSaved", cardId: "c-0-a" });
    session.handleEvent({ type: "cardSaved", cardId: id! });
    flushSync();
    expect(session.stepId).toBe("saveCard");
    board.focus.exitEdit();
    flushSync();
    expect(session.stepId).toBe("leaveCard");
  });

  it("completes deleting and restoring for the practice card only", async () => {
    const { session, act } = watch(board, "createCard");
    await act("createCardBelow");
    board.focus.exitEdit();
    boardState.cardsByColumn.set("col-0", [
      makeCard("c-0-a", "col-0"),
      makeCard("created-card-1", "col-0", { content: "practice" }),
    ]);
    await board.data.refreshDeck();
    session.next();
    session.next();
    session.next();
    flushSync();
    expect(session.stepId).toBe("deleteRestore");

    board.focus.handleFocusCard(0, 0);
    await act("deleteCard");
    expect(session.practiceCardDeleted).toBe(false);
    board.focus.handleFocusCard(0, 0);
    await act("deleteCard");
    expect(session.practiceCardDeleted).toBe(true);
    expect(session.exerciseDone).toBe(false);

    boardState.cardsByColumn.set("col-0", [
      makeCard("created-card-1", "col-0", { content: "practice" }),
    ]);
    await act("undo");
    expect(session.practiceCardDeleted).toBe(false);
    expect(session.exerciseDone).toBe(true);
    expect(session.stepId).toBe("deleteRestore");
  });

  it("counts deleting the practice card's column, and restoring it from the trash", async () => {
    const { session } = watch(board, "deleteRestore");
    session.practiceCardId = "practice";
    const cards = [makeCard("practice", "col-0", { content: "practice" })];
    boardState.cardsByColumn.set("col-0", cards);
    await board.data.refreshDeck();
    flushSync();
    const columns = boardState.columns;
    await board.data.deleteColumn("col-0");
    flushSync();
    expect(session.practiceCardDeleted).toBe(true);
    boardState.columns = columns;
    await board.data.restoreTrashItem({
      type: "column",
      id: "col-0",
      column: columns[0],
      deletedAt: "",
    });
    flushSync();
    expect(session.exerciseDone).toBe(true);
  });

  it("counts a deletion after the step was left and entered again", async () => {
    const { session, act } = watch(board, "deleteRestore");
    session.practiceCardId = "c-0-a";
    session.next();
    session.back();
    board.focus.handleFocusCard(0, 0);
    await act("deleteCard");
    expect(session.practiceCardDeleted).toBe(true);
  });

  it("does not count what others delete or restore", async () => {
    const { session, act } = watch(board, "deleteRestore");
    session.practiceCardId = "practice";
    const external = async (...cards: ReturnType<typeof makeCard>[]) => {
      boardState.cardsByColumn.set("col-0", cards);
      await board.data.applyExternalChange(() => true);
      flushSync();
    };
    const practice = makeCard("practice", "col-0", { content: "practice" });
    await external(practice);
    await external();
    expect(session.practiceCardDeleted).toBe(false);
    await external(practice);
    expect(session.exerciseDone).toBe(false);

    board.focus.handleFocusCard(0, 0);
    await act("deleteCard");
    expect(session.practiceCardDeleted).toBe(true);
    await external(practice);
    expect(session.practiceCardDeleted).toBe(false);
    expect(session.exerciseDone).toBe(false);
  });

  it("does not call a dropped empty card a deletion, and adopts the next one", async () => {
    const { session, act } = watch(board, "deleteRestore");
    await act("createCardBelow");
    expect(session.practiceCardId).toBe("created-card-1");
    boardState.cardsByColumn.set("col-0", [makeCard("c-0-a", "col-0")]);
    await board.data.refreshDeck();
    board.focus.exitEdit();
    flushSync();
    expect(session.practiceCardDeleted).toBe(false);
    await act("createCardBelow");
    expect(session.practiceCardId).toBe("created-card-2");
  });

  it("does not mistake a deck switch for a deletion", async () => {
    const { session, act } = watch(board, "deleteRestore");
    await act("createCardBelow");
    board.focus.exitEdit();
    flushSync();
    const other = makeDeck("deck-2");
    boardState.columns = [makeColumn("other", "deck-2")];
    boardState.cardsByColumn = new Map();
    await board.data.selectDeck(other);
    flushSync();
    expect(session.practiceCardDeleted).toBe(false);
    expect(session.exerciseDone).toBe(false);
  });
});

describe("TutorialSession navigation", () => {
  it("waits for Next after the column exercise", async () => {
    const { session, act } = watch(await twoColumnBoard(), "manageColumns");
    await act("createColumn");
    expect(session.stepId).toBe("manageColumns");
    expect(session.exerciseDone).toBe(true);
    expect(session.practiceColumnId).toBe("created-1");
    session.next();
    expect(session.stepId).toBe("deleteRestore");
    expect(session.exerciseDone).toBe(false);
  });

  it("reports steps, stops at the first one and finishes after the last", async () => {
    const onStepChange = vi.fn();
    const onFinish = vi.fn();
    const { session } = watch(await twoColumnBoard(), "discover", { onStepChange, onFinish });
    expect(session.handsOn).toBe(false);
    session.next();
    expect(onStepChange).toHaveBeenLastCalledWith(11);
    expect(session.isLast).toBe(true);
    session.next();
    expect(onFinish).toHaveBeenCalledOnce();

    const first = new TutorialSession({ cardContent: () => null });
    first.back();
    expect(first.stepId).toBe("welcome");
    first.handleEvent({ type: "cardCreated", cardId: "x" });
    expect(first.practiceCardId).toBeNull();
  });
});
