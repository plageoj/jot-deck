import type { LinkHints } from "./externalLinks";
import type { FocusMode } from "#lib/keybindings.ts";
import type { Card } from "#lib/types.ts";
import type { DeckData } from "./deckData.svelte";

export type PaletteType = "column" | "deck" | "tag" | "trash" | "activity" | "command" | null;

export const FOCUS_STATE_PREFIX = "jot-deck:focus:";

type PersistedFocusMode = "column" | "card";

type PersistedFocusState = {
  focusedColumnIndex: number;
  lastFocusedCardByColumn: Record<string, number>;
  focusMode: PersistedFocusMode;
};

export class FocusManager {
  private readonly data: DeckData;

  // Focus state
  focusMode = $state<FocusMode>("card");
  focusedColumnIndex = $state(0);
  focusedCardIndex = $state(0);
  editingCardId = $state<string | null>(null);

  // Overlay state
  showCheatsheet = $state(false);
  showSettings = $state(false);
  showKeybindings = $state(false);
  showAbout = $state(false);
  showReporters = $state(false);
  activePalette = $state<PaletteType>(null);
  previousFocusMode = $state<FocusMode>("column");
  /** Card the activity palette is limited to; `null` for the whole deck. */
  activityCardId = $state<string | null>(null);

  // Per-column card index memory. Reactive so persistence effects fire on
  // mutation (Svelte 5 deep-proxies $state objects).
  lastFocusedCardByColumn = $state<Record<string, number>>({});

  // Clipboard
  clipboardCard = $state<Card | null>(null);
  /** Link hint mode: the card whose numbered links are on screen, waiting
   * for a digit key to pick one. `null` when no hints are shown. */
  linkHints = $state<LinkHints | null>(null);

  // Scroll callback — set by the page component after mount
  onScrollToColumn: ((index: number) => void) | null = null;

  // Deck currently associated with persistence. Only set via setCurrentDeck.
  private currentDeckId: string | null = null;

  // Pending focus mode to apply once the active deck's columns finish loading
  // (clampToLoadedDeck). Restoring the mode before the column list is ready
  // would let `card` mode trigger scroll effects against stale columns.
  private pendingFocusMode: PersistedFocusMode | null = null;

  // The card being created for editing, and where focus was before it. If the
  // card is discarded on exit (dismissed while still empty), focus returns to
  // `restore` — unless the user moved focus meanwhile, which clears it.
  private newCard: {
    cardId: string;
    columnIndex: number;
    cardIndex: number;
    restore: { mode: PersistedFocusMode; cardIndex: number } | null;
  } | null = null;

  constructor(data: DeckData) {
    this.data = data;
  }

  scrollToFocusedColumn() {
    this.onScrollToColumn?.(this.focusedColumnIndex);
  }

  saveCurrentCardIndex() {
    const column = this.data.columns[this.focusedColumnIndex];
    if (column) {
      this.lastFocusedCardByColumn[column.id] = this.focusedCardIndex;
    }
  }

  restoreCardIndex() {
    const column = this.data.columns[this.focusedColumnIndex];
    if (!column) return;

    const cards = this.data.cardsByColumn[column.id] ?? [];
    const saved = this.lastFocusedCardByColumn[column.id];

    if (saved !== undefined && saved < cards.length) {
      this.focusedCardIndex = saved;
    } else {
      this.focusedCardIndex = Math.max(0, cards.length - 1);
    }
  }

  /**
   * Pull focus back into range after columns/cards change underneath it
   * (e.g. undo/redo of a create or delete). A stale column index would
   * otherwise be sent to the backend as an insert/move position.
   */
  clampToCurrentDeck() {
    const lastColumn = Math.max(0, this.data.columns.length - 1);
    this.focusedColumnIndex = Math.min(Math.max(this.focusedColumnIndex, 0), lastColumn);
    const column = this.data.columns[this.focusedColumnIndex];
    const cards = column ? this.data.cardsByColumn[column.id] ?? [] : [];
    this.focusedCardIndex = Math.min(
      Math.max(this.focusedCardIndex, 0),
      Math.max(0, cards.length - 1),
    );
    if (this.focusMode === "card" && cards.length === 0) {
      this.focusMode = "column";
    }
  }

  startEdit(cardId: string) {
    this.linkHints = null;
    this.editingCardId = cardId;
    this.focusMode = "edit";
  }

  /** Remember the current column/card focus as the place to return to if the
   * new card `cardId` is discarded when its editor exits. */
  rememberFocusBeforeNewCard(cardId: string, mode: PersistedFocusMode, cardIndex: number) {
    const location = this.locateCard(cardId);
    this.newCard = location && { cardId, ...location, restore: { mode, cardIndex } };
  }

  exitEdit() {
    const cardId = this.editingCardId;
    const newCard = this.newCard;
    this.newCard = null;
    this.editingCardId = null;
    this.focusMode = "card";
    if (newCard === null || newCard.cardId !== cardId || this.locateCard(cardId)) return;
    if (newCard.restore) {
      this.focusMode = newCard.restore.mode;
      this.focusedCardIndex = newCard.restore.cardIndex;
    } else if (
      // The user moved focus while editing (e.g. clicked another card). Keep
      // that choice, following its card up past the removed one.
      this.focusedColumnIndex === newCard.columnIndex &&
      this.focusedCardIndex > newCard.cardIndex
    ) {
      this.focusedCardIndex--;
    }
    this.clampToCurrentDeck();
  }

  private locateCard(cardId: string): { columnIndex: number; cardIndex: number } | null {
    for (const [columnIndex, column] of this.data.columns.entries()) {
      const cardIndex = (this.data.cardsByColumn[column.id] ?? []).findIndex(
        (card) => card.id === cardId,
      );
      if (cardIndex !== -1) return { columnIndex, cardIndex };
    }
    return null;
  }

  openPalette(type: PaletteType) {
    if (this.focusMode === "command") {
      // A palette trigger while another palette is open switches to it;
      // previousFocusMode still points at the board mode to return to.
      if (this.activePalette) this.activePalette = type;
      return;
    }
    this.showCheatsheet = false;
    this.linkHints = null;
    this.previousFocusMode = this.focusMode;
    this.activePalette = type;
    this.focusMode = "command";
  }

  /** Open the external-change history of one card, or of the deck. */
  openActivity(cardId: string | null = null) {
    this.activityCardId = cardId;
    this.openPalette("activity");
  }

  closePalette() {
    this.activePalette = null;
    this.focusMode = this.previousFocusMode;
  }

  handleFocusColumn(columnIndex: number) {
    this.linkHints = null;
    if (this.newCard) this.newCard.restore = null;
    if (this.focusedColumnIndex !== columnIndex) {
      this.saveCurrentCardIndex();
    }
    this.focusedColumnIndex = columnIndex;
    this.focusMode = "column";
  }

  handleFocusCard(columnIndex: number, cardIndex: number) {
    this.linkHints = null;
    if (this.newCard) this.newCard.restore = null;
    if (this.focusedColumnIndex !== columnIndex) {
      this.saveCurrentCardIndex();
    }
    this.focusedColumnIndex = columnIndex;
    this.focusedCardIndex = cardIndex;
    this.focusMode = "card";
  }

  // ============================================
  // Persistence
  // ============================================

  /**
   * Switch the deck associated with persisted focus state. Persists state for
   * the previous deck (if any) and loads state for the new deck. After columns
   * load for the new deck, call `clampToLoadedDeck()` to apply the restored
   * card index and clamp out-of-range positions.
   */
  setCurrentDeck(deckId: string | null) {
    if (this.currentDeckId === deckId) return;

    if (this.currentDeckId) {
      this.persistCurrent();
    }
    this.currentDeckId = deckId;

    if (deckId) {
      const state = this.loadState(deckId);
      this.lastFocusedCardByColumn = state?.lastFocusedCardByColumn
        ? { ...state.lastFocusedCardByColumn }
        : {};
      this.focusedColumnIndex = state?.focusedColumnIndex ?? 0;
      this.pendingFocusMode = state?.focusMode ?? "column";
    } else {
      this.lastFocusedCardByColumn = {};
      this.focusedColumnIndex = 0;
      this.pendingFocusMode = null;
    }
    this.focusedCardIndex = 0;
    // Park focus on the column until clampToLoadedDeck runs against the
    // freshly loaded column list. The persisted mode is applied there.
    this.focusMode = "column";
  }

  /**
   * Apply saved card index for the focused column and clamp focus to current
   * deck size. Call after columns/cards finish loading for the active deck.
   */
  clampToLoadedDeck() {
    if (this.data.columns.length === 0) {
      this.focusedColumnIndex = 0;
      this.focusedCardIndex = 0;
      this.focusMode = "column";
      this.pendingFocusMode = null;
      return;
    }
    if (this.focusedColumnIndex >= this.data.columns.length) {
      this.focusedColumnIndex = this.data.columns.length - 1;
    }
    this.restoreCardIndex();

    // Apply the persisted focus mode now that indices are valid. Card mode
    // is only restored if the focused column actually has cards — otherwise
    // there's nothing to focus on.
    const column = this.data.columns[this.focusedColumnIndex];
    const cards = column ? this.data.cardsByColumn[column.id] ?? [] : [];
    if (this.pendingFocusMode === "card" && cards.length > 0) {
      this.focusMode = "card";
    } else {
      this.focusMode = "column";
    }
    this.pendingFocusMode = null;
  }

  /** Persist current focus state to localStorage for the active deck. */
  persistCurrent() {
    if (!this.currentDeckId) return;
    const snapshot: Record<string, number> = { ...this.lastFocusedCardByColumn };
    const column = this.data.columns[this.focusedColumnIndex];
    if (column) {
      snapshot[column.id] = this.focusedCardIndex;
    }
    // Only persist column / card. Edit and command modes are transient and
    // should not be restored on next launch.
    const mode: PersistedFocusMode =
      this.focusMode === "card" ? "card" : "column";
    try {
      localStorage.setItem(
        FOCUS_STATE_PREFIX + this.currentDeckId,
        JSON.stringify({
          focusedColumnIndex: this.focusedColumnIndex,
          lastFocusedCardByColumn: snapshot,
          focusMode: mode,
        } satisfies PersistedFocusState),
      );
    } catch {
      // localStorage unavailable — ignore
    }
  }

  /** Remove persisted focus state for a deck (e.g., after deck deletion). */
  static clearStateFor(deckId: string) {
    try {
      localStorage.removeItem(FOCUS_STATE_PREFIX + deckId);
    } catch {
      // ignore
    }
  }

  /**
   * Whether `clampToLoadedDeck()` should run for the just-loaded deck.
   *
   * Returns false if no deck has loaded, the load is already restored, or the
   * load belongs to a stale deck switch (rapid A→B→C where B's selectDeck
   * resolves after C is selected — clamping in that window would apply C's
   * restored indices against B's column list).
   */
  static shouldClampForLoadedDeck(opts: {
    loaded: string | null;
    restoredForDeckId: string | null;
    currentDeckId: string | null;
  }): boolean {
    const { loaded, restoredForDeckId, currentDeckId } = opts;
    if (!loaded) return false;
    if (restoredForDeckId === loaded) return false;
    if (loaded !== currentDeckId) return false;
    return true;
  }

  private loadState(deckId: string): PersistedFocusState | null {
    try {
      const raw = localStorage.getItem(FOCUS_STATE_PREFIX + deckId);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<PersistedFocusState>;
      const focusedColumnIndex =
        typeof parsed.focusedColumnIndex === "number" &&
        parsed.focusedColumnIndex >= 0
          ? parsed.focusedColumnIndex
          : 0;
      const lastFocusedCardByColumn =
        parsed.lastFocusedCardByColumn &&
        typeof parsed.lastFocusedCardByColumn === "object"
          ? parsed.lastFocusedCardByColumn
          : {};
      const focusMode: PersistedFocusMode =
        parsed.focusMode === "card" ? "card" : "column";
      return { focusedColumnIndex, lastFocusedCardByColumn, focusMode };
    } catch {
      return null;
    }
  }
}
