import { describe, expect, it } from "vitest";
import type { BoardSnapshot } from "./boardSnapshot";
import { describeStep, TUTORIAL_STEPS, type StepId, type StepProgress } from "./steps";

const BOARD: BoardSnapshot = {
  deckId: "deck",
  mode: "column",
  columnIds: ["a", "b"],
  columnId: "a",
  cardIds: ["1", "2"],
  cardId: null,
  editingCardId: null,
  deckHasCards: true,
  revision: null,
};
const PROGRESS: StepProgress = {
  practiceCardId: null,
  practiceCardPresent: false,
  practiceCardDeleted: false,
  practiceColumnId: null,
  exerciseDone: false,
  vim: false,
};
const PRACTICE: Partial<StepProgress> = { practiceCardId: "1", practiceCardPresent: true };

function view(
  step: StepId,
  board: Partial<BoardSnapshot> = {},
  progress: Partial<StepProgress> = {},
) {
  return describeStep(step, { ...BOARD, ...board }, { ...PROGRESS, ...progress });
}

function actions(v: ReturnType<typeof view>): string[] {
  return v.hints.flatMap((h) => h.keys.map((k) => ("action" in k ? k.action : Object.values(k)[0])));
}

const onCard = { mode: "card", cardId: "1" } as const;
const editing = { mode: "edit", cardId: "1", editingCardId: "1" } as const;

describe("describeStep", () => {
  it("always has something to say", () => {
    const boards: Partial<BoardSnapshot>[] = [
      {},
      onCard,
      editing,
      { deckId: null, columnIds: [], columnId: null, cardIds: [] },
      { columnIds: [], columnId: null, cardIds: [], deckHasCards: false },
    ];
    for (const { id } of TUTORIAL_STEPS) {
      for (const board of boards) {
        const v = view(id, board);
        expect(v.title).toBeTruthy();
        expect(v.body).toBeTruthy();
      }
    }
  });

  it("gets the user out of states that block an exercise", () => {
    const empty = { columnIds: [], columnId: null, cardIds: [], deckHasCards: false };
    expect(view("moveColumns", { deckId: null }).body).toMatch(/Open or create a deck/);
    expect(actions(view("moveColumns", empty))).toEqual(["createColumn"]);
    expect(actions(view("manageColumns", empty))).toEqual(["createColumn"]);
    expect(actions(view("leaveCard", editing, PRACTICE))).toEqual(["Ctrl+Enter", "Escape"]);
    expect(actions(view("leaveCard", editing, { ...PRACTICE, vim: true }))).toEqual([
      "Ctrl+Enter",
      ":wq",
      ":q",
    ]);
  });

  it("never asks to write in a card that is not the practice card", () => {
    for (const { id, handsOn } of TUTORIAL_STEPS) {
      if (!handsOn) continue;
      const v = view(id, editing, { practiceCardId: "2", practiceCardPresent: true });
      expect(actions(v)).toEqual(["Escape"]);
      expect(v.body).toMatch(/without saving/);
    }
  });

  it("makes the movement steps possible on a small deck", () => {
    expect(actions(view("moveColumns"))).toEqual(["moveLeft", "moveRight"]);
    expect(actions(view("moveColumns", { columnIds: ["a"] }))).toContain("createColumn");
    expect(actions(view("enterCards"))).toEqual(["enterCardFocusFirst"]);
    expect(actions(view("enterCards", onCard))).toEqual(["exitToColumn", "enterCardFocusFirst"]);
    expect(actions(view("enterCards", { cardIds: [] }))).toEqual([
      "moveLeft",
      "moveRight",
      "createCard",
    ]);
    expect(actions(view("enterCards", { cardIds: [], deckHasCards: false }))).toEqual([
      "createCard",
    ]);
    expect(actions(view("moveCards"))).toEqual(["enterCardFocusFirst"]);
    expect(actions(view("moveCards", onCard))).toEqual(["moveDown", "moveUp"]);
    expect(actions(view("moveCards", { ...onCard, cardIds: ["1"] }))).toContain("createCardBelow");
    expect(actions(view("leaveCard"))).toEqual(["enterCardFocusFirst"]);
    expect(actions(view("leaveCard", onCard))).toEqual(["exitToColumn"]);
  });

  it("follows the practice card through writing and saving", () => {
    expect(actions(view("createCard"))).toEqual(["createCard"]);
    expect(actions(view("createCard", onCard))).toEqual(["createCardBelow"]);
    expect(actions(view("saveCard", editing, PRACTICE))).toEqual(["Ctrl+Enter", "Escape"]);
    expect(view("saveCard", editing, PRACTICE).target).toEqual({ kind: "card", id: "1" });
    expect(actions(view("saveCard"))).toEqual(["createCard"]);
    expect(actions(view("saveCard", onCard, PRACTICE))).toEqual(["startEdit"]);
    expect(view("saveCard", {}, PRACTICE).offerPracticeCard).toBe(true);
  });

  it("offers deleting a column only on the one just created", () => {
    const done = { exerciseDone: true, practiceColumnId: "a" };
    expect(actions(view("manageColumns"))).toEqual(["createColumn"]);
    expect(actions(view("manageColumns", {}, done))).toEqual(["renameColumn", "deleteColumn"]);
    expect(actions(view("manageColumns", { columnId: "b" }, done))).toEqual([]);
    expect(actions(view("manageColumns", onCard, done))).toEqual([]);
    expect(actions(view("manageColumns", { columnIds: ["b"] }, done))).toEqual(["undo"]);
  });

  it("offers the delete key only on the practice card", () => {
    expect(actions(view("deleteRestore", onCard, PRACTICE))).toEqual(["deleteCard"]);
    for (const board of [{}, { mode: "card", cardId: "2" } as const]) {
      const v = view("deleteRestore", board, PRACTICE);
      expect(actions(v)).toEqual([]);
      expect(v.offerPracticeCard).toBe(true);
    }
    expect(actions(view("deleteRestore", onCard))).toEqual(["createCardBelow"]);
    expect(
      actions(view("deleteRestore", onCard, { practiceCardId: "9", practiceCardDeleted: true })),
    ).toEqual(["undo"]);
    expect(
      actions(view("deleteRestore", onCard, { ...PRACTICE, exerciseDone: true })),
    ).toEqual(["showTrashPalette"]);
  });
});
