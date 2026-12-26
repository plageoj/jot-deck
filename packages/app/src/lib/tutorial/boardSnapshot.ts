import type { DeckData } from "#lib/deckData.svelte.ts";
import type { FocusManager } from "#lib/focusManager.svelte.ts";

/** The part of the board the tutorial judges steps by. */
export interface BoardSnapshot {
  /** `null` when no deck is open or it failed to load. */
  deckId: string | null;
  mode: "column" | "card" | "edit";
  columnIds: string[];
  /** Focused column. */
  columnId: string | null;
  /** Cards of the focused column. */
  cardIds: string[];
  /** Focused card; `null` in column focus. */
  cardId: string | null;
  editingCardId: string | null;
  deckHasCards: boolean;
  /** Changes identity with every (re)load of the board, whatever it brought. */
  revision: unknown;
}

/**
 * Reads the board, tracking everything it touches when called in an effect.
 * Returns `null` for passing states to wait out: a palette on top of the
 * board, or a deck switch whose columns have not arrived.
 */
export function takeBoardSnapshot(data: DeckData, focus: FocusManager): BoardSnapshot | null {
  const mode = focus.focusMode;
  if (mode === "command") return null;
  const available = data.currentDeck !== null && data.deckLoadError === null;
  if (available && !data.isDeckLoaded) return null;

  const columns = available ? data.columns : [];
  const column = columns[focus.focusedColumnIndex];
  const cards = column ? (data.cardsByColumn[column.id] ?? []) : [];
  return {
    deckId: available ? (data.currentDeck?.id ?? null) : null,
    mode,
    columnIds: columns.map((c) => c.id),
    columnId: column?.id ?? null,
    cardIds: cards.map((c) => c.id),
    cardId: mode === "column" ? null : (cards[focus.focusedCardIndex]?.id ?? null),
    editingCardId: focus.editingCardId,
    deckHasCards: columns.some((c) => (data.cardsByColumn[c.id] ?? []).length > 0),
    revision: data.columns,
  };
}
