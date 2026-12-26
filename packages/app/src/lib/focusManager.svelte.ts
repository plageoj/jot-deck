import { tick } from "svelte";
import type { LinkHints } from "./externalLinks";
import type { FocusMode } from "#lib/keybindings.ts";
import type { Card } from "#lib/types.ts";
import type { DeckData } from "./deckData.svelte";

export type PaletteType = "column" | "deck" | "tag" | "trash" | "activity" | "command" | null;

export const FOCUS_STATE_PREFIX = "jot-deck:focus:";

/** Where focus states are kept, the preferred one first. Tabs share the latter.
 * Functions, because mere access throws when the browser blocks storage. */
const FOCUS_STORAGES = [() => sessionStorage, () => localStorage];

type PersistedFocusMode = "column" | "card";

type PersistedFocusState = {
  focusedColumnIndex: number;
  lastFocusedCardByColumn: Record<string, number>;
  focusMode: PersistedFocusMode;
};

/** Where the cards and columns were before the board changed. */
interface BoardOrder {
  columnIds: string[];
  cardIds: Record<string, string[]>;
}

/** Index in `after` of the item at `index` in `before`. If it is gone: of the
 * item that followed it, else the one before it, as after deleting it here. */
function followItem(before: readonly string[], index: number, after: readonly string[]): number {
  index = Math.max(0, index);
  for (const id of [...before.slice(index), ...before.slice(0, index).reverse()]) {
    const found = after.indexOf(id);
    if (found !== -1) return found;
  }
  return Math.min(index, Math.max(0, after.length - 1));
}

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

  /** Called when focus went to an item that the keys typed so far were not meant
   * for: a neighbour, after the focused one was removed outside this window
   * (whichever load brought that in), or something on another deck. */
  onFocusReplaced: (() => void) | null = null;

  /** For each column that was deleted while it had focus, the one focus went to. */
  private readonly columnFocusedInstead = new Map<string, string>();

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
    restore: { mode: PersistedFocusMode; cardId: string | null } | null;
  } | null = null;

  constructor(data: DeckData) {
    this.data = data;
    data.aroundBoardChange = (change, isExternal) => this.followBoardChange(change, isExternal);
    data.onRestored = (type, id) => {
      if (type === "card") this.focusRestoredCard(id);
      else this.focusRestoredColumn(id);
    };
  }

  // Focus is stored as indices. Everything that replaces the columns or cards of
  // the loaded deck goes through here, so that it stays on the same card and
  // column even if the change brings in what others added, moved or deleted.
  private followBoardChange(change: () => void, isExternal: boolean) {
    const before = this.boardOrder();
    const columnIndex = this.focusedColumnIndex;
    const cardIndex = this.focusedCardIndex;
    change();
    const columnId = before.columnIds[columnIndex];
    // Nothing was focused, e.g. because the deck has just been selected.
    if (columnId === undefined) return;

    const after = this.boardOrder();
    for (const [id, index] of Object.entries(this.lastFocusedCardByColumn)) {
      if (!before.cardIds[id] || !after.cardIds[id]) continue;
      const followed = followItem(before.cardIds[id], index, after.cardIds[id]);
      if (followed !== index) this.lastFocusedCardByColumn[id] = followed;
    }

    const mode = this.focusMode === "command" ? this.previousFocusMode : this.focusMode;
    const cardId = before.cardIds[columnId]?.[cardIndex];
    const card = mode === "column" || !cardId ? null : this.locateCard(cardId);
    if (card) {
      this.focusedColumnIndex = card.columnIndex;
      this.focusedCardIndex = card.cardIndex;
    } else {
      this.focusedColumnIndex = followItem(before.columnIds, columnIndex, after.columnIds);
      if (after.columnIds[this.focusedColumnIndex] === columnId) {
        this.focusedCardIndex = followItem(
          before.cardIds[columnId] ?? [],
          cardIndex,
          after.cardIds[columnId] ?? [],
        );
      } else {
        this.focusedCardIndex = 0;
        this.restoreCardIndex();
      }
    }
    this.leaveEmptyCardFocus();
    // A column can come back by other ways than undo, which leaves its entry here,
    // and then be deleted without having focus.
    for (const id of before.columnIds) {
      if (!after.columnIds.includes(id)) this.columnFocusedInstead.delete(id);
    }
    const focusedColumnId = after.columnIds[this.focusedColumnIndex];
    if (!after.columnIds.includes(columnId) && focusedColumnId) {
      this.columnFocusedInstead.set(columnId, focusedColumnId);
    }

    const isGone = mode === "column" ? !after.columnIds.includes(columnId) : !card;
    const isReplaced =
      isGone && ![columnId, cardId].some((id) => id && this.data.wasRemovedHere(id));
    if (isReplaced) this.onFocusReplaced?.();
    if ((isExternal || isReplaced) && this.focusedColumnIndex !== columnIndex) {
      void tick().then(() => this.scrollToFocusedColumn());
    }
  }

  private boardOrder(): BoardOrder {
    const { columns, cardsByColumn } = this.data;
    return {
      columnIds: columns.map(({ id }) => id),
      cardIds: Object.fromEntries(
        columns.map(({ id }) => [id, (cardsByColumn[id] ?? []).map((card) => card.id)]),
      ),
    };
  }

  /** Card focus needs a card. Applies to the mode a palette returns to as well. */
  private leaveEmptyCardFocus() {
    const column = this.data.columns[this.focusedColumnIndex];
    if (column && (this.data.cardsByColumn[column.id] ?? []).length > 0) return;
    if (this.focusMode === "card") this.focusMode = "column";
    else if (this.focusMode === "command" && this.previousFocusMode === "card") {
      this.previousFocusMode = "column";
    }
  }

  /** Undoing a delete puts focus back on the card, unless the user has moved on
   * to another column. */
  private focusRestoredCard(cardId: string) {
    const location = this.locateCard(cardId);
    if (this.focusMode === "card" && location?.columnIndex === this.focusedColumnIndex) {
      this.focusedCardIndex = location.cardIndex;
    }
  }

  /** The same for a column: if focus is still on the one it went to when the
   * column was deleted, it goes back. */
  private focusRestoredColumn(columnId: string) {
    const index = this.data.columns.findIndex(({ id }) => id === columnId);
    const focused = this.data.columns[this.focusedColumnIndex];
    if (index === -1 || !focused || this.columnFocusedInstead.get(columnId) !== focused.id) return;
    if (this.focusMode !== "column" && this.focusMode !== "card") return;
    this.saveCurrentCardIndex();
    this.focusedColumnIndex = index;
    this.restoreCardIndex();
    this.leaveEmptyCardFocus();
    void tick().then(() => this.scrollToFocusedColumn());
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

  /** Remember where focus was before the new card `cardId`: the place to return
   * to if it is discarded when its editor exits. Without a `previousCardId`
   * focus stays next to where the new card was. */
  rememberFocusBeforeNewCard(
    cardId: string,
    mode: PersistedFocusMode,
    previousCardId: string | null,
  ) {
    this.newCard = this.locateCard(cardId) && {
      cardId,
      restore: { mode, cardId: previousCardId },
    };
  }

  exitEdit() {
    const cardId = this.editingCardId;
    const newCard = this.newCard;
    this.newCard = null;
    this.editingCardId = null;
    this.focusMode = "card";
    if (newCard === null || newCard.cardId !== cardId || this.locateCard(cardId)) return;
    // Without `restore` the user moved focus while editing (e.g. clicked another
    // card), which is kept.
    if (newCard.restore) {
      this.focusMode = newCard.restore.mode;
      const previous = newCard.restore.cardId && this.locateCard(newCard.restore.cardId);
      if (previous) {
        this.focusedColumnIndex = previous.columnIndex;
        this.focusedCardIndex = previous.cardIndex;
      }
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

  /** A palette can be opened while a deck is loading. It keeps the keys, and the
   * mode restored meanwhile is the one to return to. */
  private setBoardMode(mode: PersistedFocusMode) {
    if (this.focusMode === "command" && this.activePalette) this.previousFocusMode = mode;
    else this.focusMode = mode;
  }

  /**
   * Switch the deck associated with persisted focus state. Persists state for
   * the previous deck (if any) and loads state for the new deck. After columns
   * load for the new deck, call `clampToLoadedDeck()` to apply the restored
   * card index and clamp out-of-range positions.
   */
  setCurrentDeck(deckId: string | null) {
    if (this.currentDeckId === deckId) return;

    // Once another deck is selected, the columns that the indices refer to are
    // gone. The state was persisted when it last changed.
    const { currentDeck } = this.data;
    if (!currentDeck || currentDeck.id === this.currentDeckId) this.persistCurrent();
    this.currentDeckId = deckId;
    this.columnFocusedInstead.clear();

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
    this.setBoardMode("column");
    this.onFocusReplaced?.();
  }

  /**
   * Apply saved card index for the focused column and clamp focus to current
   * deck size. Call after columns/cards finish loading for the active deck.
   */
  clampToLoadedDeck() {
    if (this.data.columns.length === 0) {
      this.focusedColumnIndex = 0;
      this.focusedCardIndex = 0;
      this.setBoardMode("column");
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
    this.setBoardMode(
      this.pendingFocusMode === "card" && cards.length > 0 ? "card" : "column",
    );
    this.pendingFocusMode = null;
  }

  /** Persist current focus state for the active deck: for this tab, and as the
   * start for tabs opened later. */
  persistCurrent() {
    if (!this.currentDeckId) return;
    const snapshot: Record<string, number> = { ...this.lastFocusedCardByColumn };
    const column = this.data.columns[this.focusedColumnIndex];
    if (column) {
      snapshot[column.id] = this.focusedCardIndex;
    }
    // Only persist column / card. Edit and command modes are transient and
    // should not be restored on next launch.
    // A palette counts as the mode that it returns to.
    const focusMode = this.focusMode === "command" ? this.previousFocusMode : this.focusMode;
    const state = JSON.stringify({
      focusedColumnIndex: this.focusedColumnIndex,
      lastFocusedCardByColumn: snapshot,
      focusMode: focusMode === "card" ? "card" : "column",
    } satisfies PersistedFocusState);
    const key = FOCUS_STATE_PREFIX + this.currentDeckId;
    for (const getStorage of FOCUS_STORAGES) {
      try {
        getStorage().setItem(key, state);
      } catch {
        // Full or unavailable. What an earlier call stored is out of date, and
        // would be preferred to what the other storage may have taken.
        try {
          getStorage().removeItem(key);
        } catch {
          // Unavailable, so there is nothing to read from it either.
        }
      }
    }
  }

  /** Remove persisted focus state for a deck (e.g., after deck deletion). */
  static clearStateFor(deckId: string) {
    for (const getStorage of FOCUS_STORAGES) {
      try {
        getStorage().removeItem(FOCUS_STATE_PREFIX + deckId);
      } catch {
        // ignore
      }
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
    for (const getStorage of FOCUS_STORAGES) {
      const state = this.loadStateFrom(getStorage, deckId);
      if (state) return state;
    }
    return null;
  }

  private loadStateFrom(getStorage: () => Storage, deckId: string): PersistedFocusState | null {
    try {
      const raw = getStorage().getItem(FOCUS_STATE_PREFIX + deckId);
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
