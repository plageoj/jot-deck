import type { BoardEvent } from "#lib/deckData.svelte.ts";
import type { BoardSnapshot } from "./boardSnapshot";
import { TUTORIAL_STEPS, type StepId } from "./steps";

interface TutorialSessionOptions {
  /** 1-based step to start from. */
  startStep?: number;
  /** A card's text, or `null` when it is not on the board right now. */
  cardContent: (cardId: string) => string | null;
  /** Called with the 1-based number of each step entered after the first. */
  onStepChange?: (step: number) => void;
  onFinish?: () => void;
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * Progress through the tutorial. Hands-on steps complete on what happened to
 * the board (focus transitions between snapshots, and board events), never on
 * keys, so remapped keys, the mouse and Vim mode all count.
 *
 * Focus also moves without the user moving it: creating, deleting, reordering
 * and external writes first change the board, then put focus where it belongs.
 * Those changes, and the ones a deck switch makes, complete nothing.
 */
export class TutorialSession {
  index = $state(0);
  /** The card the user made for the tutorial: the only one it asks to delete. */
  practiceCardId = $state<string | null>(null);
  practiceColumnId = $state<string | null>(null);
  /** The current step's exercise is done but it still has something to show,
   * so it waits for Next instead of advancing by itself. */
  exerciseDone = $state(false);
  /** The practice card was deleted during the delete/restore step. */
  practiceCardDeleted = $state(false);

  private practiceCardSaved = false;
  /** The user restored something since the practice card was deleted. */
  private restoredByUser = false;
  private previous: BoardSnapshot | null = null;
  /** The board changed since the last input, so focus may still be put in place. */
  private settling = false;
  private readonly options: TutorialSessionOptions;

  constructor(options: TutorialSessionOptions) {
    this.options = options;
    this.index = Math.min(Math.max((options.startStep ?? 1) - 1, 0), TUTORIAL_STEPS.length - 1);
  }

  get stepId(): StepId {
    return TUTORIAL_STEPS[this.index].id;
  }

  /** Whether the user acts on the board in this step. */
  get handsOn(): boolean {
    return TUTORIAL_STEPS[this.index].handsOn;
  }

  get isLast(): boolean {
    return this.index === TUTORIAL_STEPS.length - 1;
  }

  /** Next, Skip step and Finish. */
  next() {
    if (this.isLast) this.options.onFinish?.();
    else this.enter(this.index + 1);
  }

  back() {
    if (this.index > 0) this.enter(this.index - 1);
  }

  private enter(index: number) {
    this.index = index;
    this.resetExercise();
    this.options.onStepChange?.(index + 1);
  }

  private resetExercise() {
    this.exerciseDone = false;
    this.practiceCardDeleted = false;
    this.practiceCardSaved = false;
    this.restoredByUser = false;
  }

  /** The user pressed a key or a button: what focus does next is their doing. */
  beginInput() {
    this.settling = false;
  }

  handleEvent(event: BoardEvent) {
    if (!this.handsOn) return;
    switch (event.type) {
      case "cardCreated":
        if (this.stepId === "createCard") {
          this.practiceCardId = event.cardId;
          this.next();
        } else if (!this.practiceCardId || this.options.cardContent(this.practiceCardId) === null) {
          this.practiceCardId = event.cardId;
          this.practiceCardDeleted = false;
        }
        break;
      case "cardSaved":
        if (event.cardId === this.practiceCardId) this.practiceCardSaved = true;
        break;
      case "columnCreated":
        if (this.stepId === "manageColumns") {
          this.practiceColumnId = event.columnId;
          this.exerciseDone = true;
        }
        break;
      case "cardsDeleted":
        if (
          this.stepId === "deleteRestore" &&
          this.practiceCardId &&
          event.cardIds.includes(this.practiceCardId)
        ) {
          this.practiceCardDeleted = true;
          this.restoredByUser = false;
        }
        break;
      case "restored":
        this.restoredByUser = true;
        break;
    }
  }

  observe(board: BoardSnapshot) {
    const previous = this.previous;
    this.previous = board;
    if (previous && previous.deckId !== board.deckId) {
      // The tutorial follows the user to another deck; half-done work stays behind.
      this.resetExercise();
      // Focus is put where it was on that deck last.
      this.settling = true;
      return;
    }
    if (this.stepId === "deleteRestore") {
      this.observePracticeCard(board);
      return;
    }
    if (!previous) return;
    if (this.boardChanged(previous, board)) this.settling = true;
    if (this.isCompletedBy(previous, board)) this.next();
  }

  /** Any reload counts, even one that left the focused column as it was:
   * focus is put back in place after each. A card appended locally does not
   * come with a reload. */
  private boardChanged(previous: BoardSnapshot, board: BoardSnapshot): boolean {
    return (
      previous.revision !== board.revision ||
      (previous.columnId === board.columnId && !sameList(previous.cardIds, board.cardIds))
    );
  }

  private isCompletedBy(previous: BoardSnapshot, board: BoardSnapshot): boolean {
    if (this.stepId === "saveCard") {
      return this.practiceCardSaved && board.editingCardId !== this.practiceCardId;
    }
    if (this.settling) return false;
    switch (this.stepId) {
      case "moveColumns":
        return previous.columnId !== board.columnId;
      case "enterCards":
        return previous.mode === "column" && board.cardId !== null;
      case "moveCards":
        return (
          // Not "edit": dropping an empty new card returns focus to another card.
          previous.mode === "card" &&
          board.cardId !== null &&
          previous.columnId === board.columnId &&
          previous.cardId !== board.cardId
        );
      case "leaveCard":
        return (
          previous.mode === "card" &&
          board.mode === "column" &&
          // Moving to an empty column also ends in column focus.
          previous.columnId === board.columnId
        );
      default:
        return false;
    }
  }

  /** Back after the user deleted it: by undo or from the trash. If it came back
   * without the user, the exercise starts over. */
  private observePracticeCard(board: BoardSnapshot) {
    const id = this.practiceCardId;
    if (!id || board.deckId === null || !this.practiceCardDeleted) return;
    if (this.options.cardContent(id) === null) return;
    this.practiceCardDeleted = false;
    if (this.restoredByUser) this.exerciseDone = true;
  }
}
