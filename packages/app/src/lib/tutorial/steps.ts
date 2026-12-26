import type { FocusMode } from "#lib/keybindings.ts";
import type { BoardSnapshot } from "./boardSnapshot";

/** Bump when the steps change, so a step number saved earlier is not resumed. */
export const TUTORIAL_VERSION = 1;

/** The core track, in order. A step that is not hands-on is read, then left with Next. */
export const TUTORIAL_STEPS = [
  { id: "welcome", handsOn: false },
  { id: "moveColumns", handsOn: true },
  { id: "enterCards", handsOn: true },
  { id: "moveCards", handsOn: true },
  { id: "createCard", handsOn: true },
  { id: "saveCard", handsOn: true },
  { id: "leaveCard", handsOn: true },
  { id: "manageColumns", handsOn: true },
  { id: "deleteRestore", handsOn: true },
  { id: "discover", handsOn: false },
  { id: "finish", handsOn: false },
] as const;

export type StepId = (typeof TUTORIAL_STEPS)[number]["id"];

/** A key to show: an action's current binding, a fixed sequence, or typed text. */
export type KeyRef =
  | { action: string; modes?: FocusMode[] }
  | { sequence: string }
  | { typed: string };

export interface KeyHint {
  keys: KeyRef[];
  label: string;
  /** What to do instead when none of the keys is bound. */
  fallback?: string;
}

/** The element to point at. */
export type StepTarget = { kind: "column" | "columnHeader" | "card"; id: string };

export interface StepView {
  title: string;
  body: string;
  hints: KeyHint[];
  target: StepTarget | null;
  /** Offer a button that moves board focus to the practice card. */
  offerPracticeCard?: boolean;
}

export interface StepProgress {
  practiceCardId: string | null;
  practiceCardPresent: boolean;
  practiceCardDeleted: boolean;
  practiceColumnId: string | null;
  exerciseDone: boolean;
  vim: boolean;
}

const COMMAND_PALETTE = "use the command palette";

const MOVE_COLUMNS: KeyHint = {
  keys: [{ action: "moveLeft" }, { action: "moveRight" }],
  label: "Move between columns",
  fallback: "click a column header",
};
const CREATE_COLUMN: KeyHint = {
  keys: [{ action: "createColumn" }],
  label: "Create a column",
  fallback: "use the New Column button",
};
const ENTER_CARDS: KeyHint = {
  keys: [{ action: "enterCardFocusFirst", modes: ["column"] }],
  label: "Go to the cards",
  // A click also opens the card's editor.
  fallback: "click a card, then leave its editor without saving",
};
const LEAVE_CARD: KeyHint = {
  keys: [{ action: "exitToColumn", modes: ["card"] }],
  label: "Back to the column",
  fallback: "click the column header",
};
const EDIT_CARD: KeyHint = {
  keys: [{ action: "startEdit", modes: ["card"] }],
  label: "Edit the card",
  fallback: "click the card",
};

function createCardHint(board: BoardSnapshot): KeyHint {
  return {
    keys: [
      board.mode === "column"
        ? { action: "createCard", modes: ["column"] }
        : { action: "createCardBelow", modes: ["card"] },
    ],
    label: "Create a card",
    fallback: "use the + button in a column header",
  };
}

function saveHint(vim: boolean): KeyHint {
  return {
    keys: [{ sequence: "Ctrl+Enter" }, ...(vim ? [{ typed: ":wq" }] : [])],
    label: "Save and leave the editor",
  };
}

function discardHint(vim: boolean): KeyHint {
  return { keys: [vim ? { typed: ":q" } : { sequence: "Escape" }], label: "Discard" };
}

const focusedColumn = (board: BoardSnapshot): StepTarget | null =>
  board.columnId ? { kind: "column", id: board.columnId } : null;
const focusedHeader = (board: BoardSnapshot): StepTarget | null =>
  board.columnId ? { kind: "columnHeader", id: board.columnId } : null;
const cardTarget = (id: string | null): StepTarget | null => (id ? { kind: "card", id } : null);

type Content = Omit<StepView, "title">;

/** What the coachmark says for a step, given how the board stands right now. */
export function describeStep(
  step: StepId,
  board: BoardSnapshot,
  progress: StepProgress,
): StepView {
  return { title: TITLES[step], ...describeContent(step, board, progress) };
}

const TITLES: Record<StepId, string> = {
  welcome: "Welcome to Jot Deck",
  moveColumns: "Move between columns",
  enterCards: "Go into a column",
  moveCards: "Move between cards",
  createCard: "Create a card",
  saveCard: "Write and save",
  leaveCard: "Step back out",
  manageColumns: "Add a column",
  deleteRestore: "Delete and restore",
  discover: "Find everything else",
  finish: "You're ready",
};

function describeContent(step: StepId, board: BoardSnapshot, progress: StepProgress): Content {
  switch (step) {
    case "welcome":
      return {
        body: "A deck holds columns, and columns hold cards. You drive all of it from the keyboard. This short tour lets you try the main keys on the current deck; it never changes your existing cards.",
        hints: [],
        target: null,
      };
    case "discover":
      return {
        body: "You don't have to memorize keys. The command palette searches the available commands, and the cheatsheet lists every key for where you are.",
        hints: [
          {
            keys: [{ action: "showCommandPalette" }],
            label: "Command palette",
          },
          { keys: [{ sequence: "?" }], label: "Keyboard shortcuts" },
        ],
        target: null,
      };
    case "finish":
      return {
        body: "That's the core of Jot Deck. The cards you made are ordinary cards: keep or delete them. Worth a look next: type #tags in cards to filter by them, keep several decks, and open Settings for themes, custom keys and Vim mode.",
        hints: [
          { keys: [{ action: "openTagFilter" }], label: "Filter by tag", fallback: COMMAND_PALETTE },
          { keys: [{ action: "showDeckPalette" }], label: "Switch deck", fallback: COMMAND_PALETTE },
          { keys: [{ action: "showSettings" }], label: "Settings", fallback: COMMAND_PALETTE },
        ],
        target: null,
      };
    default:
      return describeBlocker(step, board, progress) ?? describeExercise(step, board, progress);
  }
}

/** States of the board in which no exercise can be done until they are left. */
function describeBlocker(
  step: StepId,
  board: BoardSnapshot,
  { practiceCardId, vim }: StepProgress,
): Content | null {
  if (board.deckId === null) {
    return { body: "Open or create a deck to continue.", hints: [], target: null };
  }
  if (board.mode === "edit") {
    if (step === "saveCard" && board.editingCardId === practiceCardId) return null;
    if (board.editingCardId !== practiceCardId) {
      return {
        body: "This card's editor is open. Leave it without saving to continue; the card stays as it was.",
        hints: [{ ...discardHint(vim), label: "Leave without saving" }],
        target: cardTarget(board.editingCardId),
      };
    }
    return {
      body: "You are editing a card. Write something and save it, or discard it, to continue.",
      hints: [saveHint(vim), discardHint(vim)],
      target: cardTarget(board.editingCardId),
    };
  }
  if (board.columnIds.length === 0 && step !== "manageColumns") {
    return {
      body: "This deck has no columns yet. Create one first.",
      hints: [CREATE_COLUMN],
      target: null,
    };
  }
  return null;
}

function describeExercise(step: StepId, board: BoardSnapshot, progress: StepProgress): Content {
  switch (step) {
    case "moveColumns":
      if (board.columnIds.length === 1) {
        return {
          body: "This deck has a single column. Add another one, then move between them.",
          hints: [CREATE_COLUMN, MOVE_COLUMNS],
          target: focusedHeader(board),
        };
      }
      return {
        body: "The highlighted column has the focus. Move it to another column.",
        hints: [MOVE_COLUMNS],
        target: focusedHeader(board),
      };
    case "enterCards":
      return describeEnterCards(board);
    case "moveCards":
      if (board.mode === "column") return toCards(board);
      if (board.cardIds.length < 2) {
        return {
          body: "This is the only card in the column. Add another one, or move to a longer column.",
          hints: [createCardHint(board), MOVE_COLUMNS],
          target: cardTarget(board.cardId),
        };
      }
      return {
        body: "The keys act on the focused card now. Move to the next one.",
        hints: [
          {
            keys: [
              { action: "moveDown", modes: ["card"] },
              { action: "moveUp", modes: ["card"] },
            ],
            label: "Move between cards",
            fallback: "click another card, then leave its editor without saving",
          },
        ],
        target: cardTarget(board.cardId),
      };
    case "createCard":
      return {
        body: "Time to write. Create a practice card; the editor opens right away.",
        hints: [createCardHint(board)],
        target: focusedColumn(board),
      };
    case "saveCard":
      return describeSaveCard(board, progress);
    case "leaveCard":
      if (board.mode === "column") {
        return {
          ...toCards(board),
          body: "You are on the column. Go to a card, then step back out.",
        };
      }
      return {
        body: "You are on a card. Step back out to the column, where the keys act on columns.",
        hints: [LEAVE_CARD],
        target: cardTarget(board.cardId),
      };
    case "manageColumns":
      return describeManageColumns(board, progress);
    default:
      return describeDeleteRestore(board, progress);
  }
}

function toCards(board: BoardSnapshot): Content {
  if (board.cardIds.length > 0) {
    return {
      body: "You are on the column. Go to its cards first.",
      hints: [ENTER_CARDS],
      target: focusedColumn(board),
    };
  }
  return {
    body: board.deckHasCards
      ? "This column is empty. Move to a column with cards, or create a card here."
      : "There are no cards yet. Create one first.",
    hints: [...(board.deckHasCards ? [MOVE_COLUMNS] : []), createCardHint(board)],
    target: focusedColumn(board),
  };
}

function describeEnterCards(board: BoardSnapshot): Content {
  if (board.mode === "card") {
    return {
      body: "You are already on a card. Step out to the column, then go back in.",
      hints: [LEAVE_CARD, ENTER_CARDS],
      target: cardTarget(board.cardId),
    };
  }
  if (board.cardIds.length === 0) return toCards(board);
  return {
    body: "So far the keys act on the column. Go to the cards inside it.",
    hints: [ENTER_CARDS],
    target: focusedColumn(board),
  };
}

function describeSaveCard(
  board: BoardSnapshot,
  { practiceCardId, practiceCardPresent, vim }: StepProgress,
): Content {
  if (!practiceCardPresent) {
    return {
      body: "An empty card is dropped when you leave it. Create a practice card again and write something.",
      hints: [createCardHint(board)],
      target: focusedColumn(board),
    };
  }
  if (board.mode === "edit") {
    return {
      body: "Type anything, then save. Nothing is saved until you do.",
      hints: [saveHint(vim), discardHint(vim)],
      target: cardTarget(practiceCardId),
    };
  }
  return {
    body: "Open your practice card, change the text and save it.",
    hints: [EDIT_CARD],
    target: cardTarget(practiceCardId),
    offerPracticeCard: board.cardId !== practiceCardId,
  };
}

function describeManageColumns(
  board: BoardSnapshot,
  { exerciseDone, practiceColumnId }: StepProgress,
): Content {
  if (!exerciseDone || practiceColumnId === null) {
    return {
      body: "Columns split a deck by topic or stage. Create one; it opens next to the current column.",
      hints: [CREATE_COLUMN],
      target: focusedHeader(board),
    };
  }
  if (!board.columnIds.includes(practiceColumnId)) {
    return {
      body: "The new column is gone. Undo brings it back, cards included. Continue when you are ready.",
      hints: [
        { keys: [{ action: "undo" }], label: "Undo", fallback: "restore it from the trash" },
      ],
      target: null,
    };
  }
  const target: StepTarget = { kind: "columnHeader", id: practiceColumnId };
  // The delete key acts on the focused column, so it is only shown when that
  // is the one made here.
  if (board.mode !== "column" || board.columnId !== practiceColumnId) {
    return {
      body: "You made a column. Continue when you are ready.",
      hints: [],
      target,
    };
  }
  return {
    body: "You made a column. If you like, try these on it, then continue.",
    hints: [
      {
        keys: [{ action: "renameColumn", modes: ["column"] }],
        label: "Rename it",
        fallback: "double-click the header",
      },
      {
        keys: [{ action: "deleteColumn", modes: ["column"] }],
        label: "Delete it",
        fallback: COMMAND_PALETTE,
      },
    ],
    target,
  };
}

function describeDeleteRestore(
  board: BoardSnapshot,
  { exerciseDone, practiceCardId, practiceCardPresent, practiceCardDeleted }: StepProgress,
): Content {
  if (practiceCardDeleted) {
    return {
      body: "The card is gone, but nothing is lost. Undo the deletion.",
      hints: [
        { keys: [{ action: "undo" }], label: "Undo", fallback: "restore it from the trash" },
      ],
      target: null,
    };
  }
  if (exerciseDone) {
    return {
      body: "It's back. Deleted cards and columns also stay in the trash for 30 days, where you can restore any of them.",
      hints: [
        { keys: [{ action: "showTrashPalette" }], label: "Open the trash", fallback: COMMAND_PALETTE },
      ],
      target: cardTarget(practiceCardPresent ? practiceCardId : null),
    };
  }
  if (!practiceCardPresent) {
    return {
      body: "Create a practice card to delete, so your own cards stay untouched.",
      hints: [createCardHint(board)],
      target: focusedColumn(board),
    };
  }
  // The delete key acts on the focused card or column, so it is only shown on
  // the practice card.
  if (board.mode !== "card" || board.cardId !== practiceCardId) {
    return {
      body: "Go to your practice card first.",
      hints: [],
      target: cardTarget(practiceCardId),
      offerPracticeCard: true,
    };
  }
  return {
    body: "Delete your practice card. You will bring it back in a moment.",
    hints: [
      {
        keys: [{ action: "deleteCard", modes: ["card"] }],
        label: "Delete the card",
        fallback: "assign a key in Settings, or skip this step",
      },
    ],
    target: cardTarget(practiceCardId),
  };
}
