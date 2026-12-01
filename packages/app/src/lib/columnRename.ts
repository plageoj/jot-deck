import { MAX_COLUMN_DESCRIPTION_LENGTH, type Column } from "./types";

/** Which header input of an in-place column edit has (or gets) focus. */
export type ColumnRenameField = "name" | "description";

/** A column whose name and description are being edited in place in its header. */
export interface ColumnRename {
  /** Deck the column belongs to, so the draft can still be saved after a
   * deck switch has replaced the board's columns. */
  deckId: string;
  columnId: string;
  originalName: string;
  /** The stored description, `""` when the column has none. */
  originalDescription: string;
  draft: string;
  descriptionDraft: string;
  /** Input focused on the next focus request. */
  field: ColumnRenameField;
  /** Bumped on each rename request so the input takes focus again. */
  focusRequest: number;
}

/** The header edit's fields to save; an absent field is left unchanged and an
 * empty `description` clears it. */
export interface ColumnRenameChanges {
  name?: string;
  description?: string;
}

/** Number of characters in `text`, counting by code point like the core does. */
export function columnDescriptionLength(text: string): number {
  return [...text].length;
}

/** Why `description` cannot be saved, or `null` when it fits: one line of at
 * most {@link MAX_COLUMN_DESCRIPTION_LENGTH} characters. Mirrors
 * `validate_column_description` in crates/core/repository/write.rs. */
export function columnDescriptionError(description: string): string | null {
  if (/[\r\n]/.test(description)) {
    return "Column description must not contain line breaks. Keep it to one short line.";
  }
  const length = columnDescriptionLength(description);
  if (length > MAX_COLUMN_DESCRIPTION_LENGTH) {
    return `Column description too long: ${length} chars (max ${MAX_COLUMN_DESCRIPTION_LENGTH}). Keep it to one short line.`;
  }
  return null;
}

/**
 * The fields to save when `rename` is committed, or `null` when there is
 * nothing to save: both drafts are unchanged (a blank name keeps the old one),
 * or the column has left the current deck. A rename from another deck is still
 * saved — the deck switch that hid its inputs does not discard it.
 */
export function columnRenameToCommit(
  rename: ColumnRename,
  currentDeckId: string | null,
  columns: readonly Column[],
): ColumnRenameChanges | null {
  if (rename.deckId === currentDeckId && !columns.some((c) => c.id === rename.columnId)) {
    return null;
  }
  const changes: ColumnRenameChanges = {};
  const name = rename.draft.trim();
  if (name && name !== rename.originalName) changes.name = name;
  // An untouched draft keeps the stored text as is, even one that predates the
  // limit. An edited one is normalized: the input cannot hold a line break,
  // but a value set programmatically could.
  if (rename.descriptionDraft !== rename.originalDescription) {
    const description = rename.descriptionDraft.replace(/\s*[\r\n]+\s*/g, " ").trim();
    if (description !== rename.originalDescription) changes.description = description;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}
