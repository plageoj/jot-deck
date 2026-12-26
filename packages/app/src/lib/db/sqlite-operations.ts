/**
 * The app's SQL for the browser: every data operation of `DatabaseBackend`,
 * run synchronously against an already opened SQLite database.
 *
 * The rules here (positions, soft deletion, tags, locks) are a separate
 * implementation of the Rust core: when the core changes, change this too.
 *
 * Methods do not open transactions. Call them through `SqliteExecutor`, which
 * runs each write, including the reads it depends on, as one transaction.
 */

import type { BindingSpec, Database } from "@sqlite.org/sqlite-wasm";
import { ulid } from "ulid";
import { TAG_PATTERN, type Deck, type Column, type Card, type Tag } from "../types";
import type {
  CreateDeckParams,
  CreateColumnParams,
  CreateCardParams,
  ReplaceContentResult,
  DeleteCardResult,
  DeckContents,
  DeckSeed,
  FirstDeck,
  SettingsChange,
} from "./types";
import type { DatabaseOperations } from "./db-protocol";
import { applySettingsChanges, parseSettingsObject } from "./settings-changes";
import { columnDescriptionError } from "../columnRename";

const LOCK_LEASE_MS = 120_000;

export class SqliteOperations implements DatabaseOperations {
  constructor(private readonly db: Database) {}

  private run(sql: string, bind: BindingSpec): void {
    this.db.exec({ sql, bind });
  }

  private now(): string {
    return new Date().toISOString();
  }

  // ========================================
  // Deck Operations
  // ========================================

  getAllDecks(): Deck[] {
    const rows = this.db.selectArrays(
      "SELECT id, name, sort_order, created_at, updated_at FROM decks ORDER BY created_at DESC"
    );
    return rows.map((row) => this.rowToDeck(row));
  }

  getDeck(id: string): Deck {
    const rows = this.db.selectArrays(
      "SELECT id, name, sort_order, created_at, updated_at FROM decks WHERE id = ?",
      [id]
    );
    if (rows.length === 0) {
      throw new Error(`Deck not found: ${id}`);
    }
    return this.rowToDeck(rows[0]);
  }

  createDeck(params: CreateDeckParams): Deck {
    const id = ulid();
    const now = this.now();
    const sortOrder = params.sort_order || "created_desc";

    this.run(
      "INSERT INTO decks (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [id, params.name, sortOrder, now, now]
    );

    return this.getDeck(id);
  }

  ensureFirstDeck(seed: DeckSeed): FirstDeck {
    const created = this.db.selectValue("SELECT EXISTS (SELECT 1 FROM decks)") === 0;
    if (created) {
      const deck = this.createDeck({ name: seed.name });
      for (const { name, cards } of seed.columns) {
        const column = this.createColumn({ deck_id: deck.id, name });
        for (const content of cards) this.createCard({ column_id: column.id, content });
      }
    }
    return { decks: this.getAllDecks(), created };
  }

  updateDeck(
    id: string,
    name?: string,
    sortOrder?: string
  ): Deck {
    const deck = this.getDeck(id);
    const now = this.now();

    this.run(
      "UPDATE decks SET name = ?, sort_order = ?, updated_at = ? WHERE id = ?",
      [name ?? deck.name, sortOrder ?? deck.sort_order, now, id]
    );

    return this.getDeck(id);
  }

  deleteDeck(id: string): void {
    // Delete in order: card_tags, cards, columns, deck
    this.run(
      `DELETE FROM card_tags WHERE card_id IN (
        SELECT c.id FROM cards c
        JOIN columns col ON c.column_id = col.id
        WHERE col.deck_id = ?
      )`,
      [id]
    );
    this.run(
      `DELETE FROM cards WHERE column_id IN (
        SELECT id FROM columns WHERE deck_id = ?
      )`,
      [id]
    );
    this.run("DELETE FROM columns WHERE deck_id = ?", [id]);
    this.run("DELETE FROM decks WHERE id = ?", [id]);
  }

  // ========================================
  // Column Operations
  // ========================================

  getColumnsByDeck(deckId: string): Column[] {
    const rows = this.db.selectArrays(
      `SELECT id, deck_id, name, position, description, private, created_at, updated_at, deleted_at
       FROM columns
       WHERE deck_id = ? AND deleted_at IS NULL
       ORDER BY position ASC`,
      [deckId]
    );
    return rows.map((row) => this.rowToColumn(row));
  }

  getColumn(id: string): Column {
    const rows = this.db.selectArrays(
      "SELECT id, deck_id, name, position, description, private, created_at, updated_at, deleted_at FROM columns WHERE id = ?",
      [id]
    );
    if (rows.length === 0) {
      throw new Error(`Column not found: ${id}`);
    }
    return this.rowToColumn(rows[0]);
  }

  createColumn(params: CreateColumnParams): Column {
    const id = ulid();
    const now = this.now();

    // Get column count for auto-naming
    const count = this.db.selectValue(
      "SELECT COUNT(*) FROM columns WHERE deck_id = ? AND deleted_at IS NULL",
      [params.deck_id]
    ) as number;
    const name = params.name || `Column ${count + 1}`;

    // Append by default; clamp an explicit position to [0, end] so an
    // out-of-range index never leaves a gap (mirrors jot-deck-core).
    const maxPosition = this.db.selectValue(
      "SELECT COALESCE(MAX(position), -1) FROM columns WHERE deck_id = ? AND deleted_at IS NULL",
      [params.deck_id]
    ) as number;
    const nextPosition = maxPosition + 1;
    const position =
      params.position === undefined
        ? nextPosition
        : Math.min(Math.max(params.position, 0), nextPosition);
    if (position < nextPosition) {
      // Shift existing columns
      this.run(
        `UPDATE columns SET position = position + 1, updated_at = ?
         WHERE deck_id = ? AND position >= ? AND deleted_at IS NULL`,
        [now, params.deck_id, position]
      );
    }

    this.run(
      `INSERT INTO columns (id, deck_id, name, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, params.deck_id, name, position, now, now]
    );

    return this.getColumn(id);
  }

  updateColumn(
    id: string,
    name?: string,
    description?: string,
    isPrivate?: boolean,
    restore?: boolean
  ): Column {
    const current = this.getColumn(id);
    const now = this.now();

    const newName = name ?? current.name;
    // Empty description string clears to NULL; undefined leaves it unchanged.
    const newDescription =
      description === undefined ? current.description : description || null;
    // Same limit as the Tauri command: a stored description passes unchanged,
    // and an undo / redo (`restore`) may write back an over-limit one.
    if (!restore && newDescription !== null && newDescription !== current.description) {
      const error = columnDescriptionError(newDescription);
      if (error) throw new Error(error);
    }
    const newPrivate = isPrivate ?? current.private;

    this.run(
      "UPDATE columns SET name = ?, description = ?, private = ?, updated_at = ? WHERE id = ?",
      [newName, newDescription, newPrivate ? 1 : 0, now, id]
    );

    return this.getColumn(id);
  }

  moveColumn(id: string, position: number): Column {
    const column = this.getColumn(id);
    const now = this.now();
    const oldPosition = column.position;
    const maxPosition = this.db.selectValue(
      "SELECT COALESCE(MAX(position), 0) FROM columns WHERE deck_id = ? AND deleted_at IS NULL",
      [column.deck_id]
    ) as number;
    // Clamp to [0, last] so an out-of-range index never leaves a gap
    position = Math.min(Math.max(position, 0), maxPosition);

    if (position === oldPosition) return column;

    if (position < oldPosition) {
      // Moving left: shift items in [position, oldPosition) right
      this.run(
        `UPDATE columns SET position = position + 1, updated_at = ?
         WHERE deck_id = ? AND position >= ? AND position < ? AND deleted_at IS NULL`,
        [now, column.deck_id, position, oldPosition]
      );
    } else {
      // Moving right: shift items in (oldPosition, position] left
      this.run(
        `UPDATE columns SET position = position - 1, updated_at = ?
         WHERE deck_id = ? AND position > ? AND position <= ? AND deleted_at IS NULL`,
        [now, column.deck_id, oldPosition, position]
      );
    }

    this.run("UPDATE columns SET position = ?, updated_at = ? WHERE id = ?", [
      position,
      now,
      id,
    ]);

    return this.getColumn(id);
  }

  deleteColumn(id: string): void {
    const column = this.getColumn(id);
    const now = this.now();

    // Soft delete the column
    this.run("UPDATE columns SET deleted_at = ?, updated_at = ? WHERE id = ?", [
      now,
      now,
      id,
    ]);

    // Soft delete all cards in the column, marking them as deleted_with_column
    this.run(
      `UPDATE cards SET deleted_at = ?, deleted_with_column = 1, updated_at = ?
       WHERE column_id = ? AND deleted_at IS NULL`,
      [now, now, id]
    );

    // Compact positions
    this.run(
      `UPDATE columns SET position = position - 1, updated_at = ?
       WHERE deck_id = ? AND position > ? AND deleted_at IS NULL`,
      [now, column.deck_id, column.position]
    );
  }

  restoreColumn(id: string): Column {
    const column = this.getColumn(id);
    const now = this.now();

    // Get max position
    const maxPosition = this.db.selectValue(
      "SELECT COALESCE(MAX(position), -1) FROM columns WHERE deck_id = ? AND deleted_at IS NULL",
      [column.deck_id]
    ) as number;
    const newPosition = maxPosition + 1;

    // Restore column
    this.run(
      "UPDATE columns SET deleted_at = NULL, position = ?, updated_at = ? WHERE id = ?",
      [newPosition, now, id]
    );

    // Restore cards that were deleted with the column
    this.run(
      `UPDATE cards SET deleted_at = NULL, deleted_with_column = 0, updated_at = ?
       WHERE column_id = ? AND deleted_with_column = 1`,
      [now, id]
    );

    return this.getColumn(id);
  }

  getDeletedColumns(deckId: string): Column[] {
    const rows = this.db.selectArrays(
      `SELECT id, deck_id, name, position, description, private, created_at, updated_at, deleted_at
       FROM columns
       WHERE deck_id = ? AND deleted_at IS NOT NULL
       ORDER BY deleted_at DESC`,
      [deckId]
    );
    return rows.map((row) => this.rowToColumn(row));
  }

  // ========================================
  // Card Operations
  // ========================================

  getCardsByColumn(columnId: string): Card[] {
    const rows = this.db.selectArrays(
      `SELECT id, column_id, content, score, position, created_at, updated_at, deleted_at, deleted_with_column, locked_by, locked_at
       FROM cards
       WHERE column_id = ? AND deleted_at IS NULL
       ORDER BY position ASC`,
      [columnId]
    );
    return rows.map((row) => this.rowToCard(row));
  }

  getCard(id: string): Card {
    const rows = this.db.selectArrays(
      `SELECT id, column_id, content, score, position, created_at, updated_at, deleted_at, deleted_with_column, locked_by, locked_at
       FROM cards WHERE id = ?`,
      [id]
    );
    if (rows.length === 0) {
      throw new Error(`Card not found: ${id}`);
    }
    return this.rowToCard(rows[0]);
  }

  /** A live card in a deleted column would be out of sight, and its column could
   * not be deleted for good. */
  private rejectDeletedColumn(columnId: string): void {
    if (this.db.selectValue("SELECT deleted_at FROM columns WHERE id = ?", [columnId])) {
      throw new Error("Column is deleted");
    }
  }

  createCard(params: CreateCardParams): Card {
    this.rejectDeletedColumn(params.column_id);
    const id = ulid();
    const now = this.now();

    // Append by default; clamp an explicit position to [0, end] so an
    // out-of-range index never leaves a gap (mirrors jot-deck-core).
    const maxPosition = this.db.selectValue(
      "SELECT COALESCE(MAX(position), -1) FROM cards WHERE column_id = ? AND deleted_at IS NULL",
      [params.column_id]
    ) as number;
    const nextPosition = maxPosition + 1;
    const position =
      params.position === undefined
        ? nextPosition
        : Math.min(Math.max(params.position, 0), nextPosition);
    if (position < nextPosition) {
      // Shift existing cards
      this.run(
        `UPDATE cards SET position = position + 1, updated_at = ?
         WHERE column_id = ? AND position >= ? AND deleted_at IS NULL`,
        [now, params.column_id, position]
      );
    }

    this.run(
      `INSERT INTO cards (id, column_id, content, score, position, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, ?)`,
      [id, params.column_id, params.content, position, now, now]
    );

    // Sync tags
    this.syncCardTags(id, params.content);

    return this.getCard(id);
  }

  replaceCardContent(
    id: string,
    expectedContent: string,
    content: string,
  ): ReplaceContentResult {
    const card = this.getCard(id);
    if (card.deleted_at) return { status: "deleted", card };
    if (this.hasLiveLock(card)) return { status: "locked", card };
    if (card.content !== expectedContent) return { status: "changed", card };

    const updated = this.updateCardContentCas(id, content, card.updated_at);
    return { status: "applied", card: updated };
  }

  private hasLiveLock(card: Card): boolean {
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    return !!card.locked_by && !!card.locked_at && card.locked_at >= cutoff;
  }

  acquireCardLock(id: string, holder: string): Card {
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    this.run(
      `UPDATE cards SET locked_by = ?, locked_at = ?
       WHERE id = ? AND deleted_at IS NULL
         AND (locked_by IS NULL OR locked_by = ? OR locked_at IS NULL OR locked_at < ?)`,
      [
        holder,
        now,
        id,
        holder,
        cutoff,
      ],
    );
    if (this.db.changes() !== 1) {
      const card = this.getCard(id);
      throw new Error(`Card is locked by ${card.locked_by ?? "another editor"}`);
    }
    return this.getCard(id);
  }

  updateCardContentCas(
    id: string,
    content: string,
    expectedUpdatedAt: string,
  ): Card {
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    // Mirrors the Rust core: a live occupancy lock (stream or hand edit) blocks the write.
    this.run(
      `UPDATE cards SET content = ?, updated_at = ?
       WHERE id = ? AND updated_at = ? AND deleted_at IS NULL
         AND (locked_by IS NULL OR locked_at IS NULL OR locked_at < ?)`,
      [content, now, id, expectedUpdatedAt, cutoff],
    );
    const applied = this.db.changes() === 1;
    if (applied) this.syncCardTags(id, content);

    const card = this.getCard(id);
    if (applied) return card;
    if (card.deleted_at) throw new Error("Cannot update deleted card");
    // Like the core, report the lock first: re-reading does not help while it is held.
    if (card.locked_by && card.locked_at && card.locked_at >= cutoff) {
      throw new Error(`Card is locked by ${card.locked_by}`);
    }
    throw new Error("Card was modified since it was read");
  }

  updateCardContentCasOwned(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
  ): Card {
    return this.updateCardContentWithLease(
      id,
      holder,
      content,
      expectedUpdatedAt,
      false,
    );
  }

  updateCardContentCasAndRelease(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
  ): Card {
    return this.updateCardContentWithLease(
      id,
      holder,
      content,
      expectedUpdatedAt,
      true,
    );
  }

  /**
   * Match the core contract: verify the current owner, unexpired lease, and CAS
   * version in the write itself.
   */
  private updateCardContentWithLease(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
    release: boolean,
  ): Card {
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    this.run(
      `UPDATE cards
       SET content = ?, updated_at = ?, locked_at = ${release ? "NULL" : "?"}${release ? ", locked_by = NULL" : ""}
       WHERE id = ? AND locked_by = ? AND updated_at = ? AND deleted_at IS NULL
         AND locked_at >= ?`,
      release
        ? [content, now, id, holder, expectedUpdatedAt, cutoff]
        : [content, now, now, id, holder, expectedUpdatedAt, cutoff],
    );
    if (this.db.changes() !== 1) {
      throw new Error("Card edit lock is not held, has expired, or the card was modified");
    }
    this.syncCardTags(id, content);
    return this.getCard(id);
  }

  releaseCardLock(id: string, holder: string): Card {
    this.run(
      "UPDATE cards SET locked_by = NULL, locked_at = NULL WHERE id = ? AND locked_by = ?",
      [id, holder],
    );
    return this.getCard(id);
  }

  updateCardScore(id: string, delta: number): Card {
    const now = this.now();

    this.run(
      "UPDATE cards SET score = score + ?, updated_at = ? WHERE id = ?",
      [delta, now, id]
    );

    return this.getCard(id);
  }

  moveCardToColumn(id: string, columnId: string): Card {
    this.rejectDeletedColumn(columnId);
    const card = this.getCard(id);
    const now = this.now();

    // Compact positions in old column
    this.run(
      `UPDATE cards SET position = position - 1, updated_at = ?
       WHERE column_id = ? AND position > ? AND deleted_at IS NULL`,
      [now, card.column_id, card.position]
    );

    // Get max position in new column
    const maxPosition = this.db.selectValue(
      "SELECT COALESCE(MAX(position), -1) FROM cards WHERE column_id = ? AND deleted_at IS NULL",
      [columnId]
    ) as number;
    const newPosition = maxPosition + 1;

    // Move card
    this.run(
      "UPDATE cards SET column_id = ?, position = ?, updated_at = ? WHERE id = ?",
      [columnId, newPosition, now, id]
    );

    return this.getCard(id);
  }

  moveCard(id: string, position: number): Card {
    const card = this.getCard(id);
    const now = this.now();
    const oldPosition = card.position;
    const maxPosition = this.db.selectValue(
      "SELECT COALESCE(MAX(position), 0) FROM cards WHERE column_id = ? AND deleted_at IS NULL",
      [card.column_id]
    ) as number;
    // Clamp to [0, last] so an out-of-range index never leaves a gap
    position = Math.min(Math.max(position, 0), maxPosition);

    if (position === oldPosition) return card;

    if (position < oldPosition) {
      // Moving up: shift items in [position, oldPosition) down
      this.run(
        `UPDATE cards SET position = position + 1, updated_at = ?
         WHERE column_id = ? AND position >= ? AND position < ? AND deleted_at IS NULL`,
        [now, card.column_id, position, oldPosition]
      );
    } else {
      // Moving down: shift items in (oldPosition, position] up
      this.run(
        `UPDATE cards SET position = position - 1, updated_at = ?
         WHERE column_id = ? AND position > ? AND position <= ? AND deleted_at IS NULL`,
        [now, card.column_id, oldPosition, position]
      );
    }

    this.run("UPDATE cards SET position = ?, updated_at = ? WHERE id = ?", [
      position,
      now,
      id,
    ]);

    return this.getCard(id);
  }

  deleteCard(id: string): void {
    const card = this.getCard(id);
    const now = this.now();

    // Soft delete the card
    this.run("UPDATE cards SET deleted_at = ?, updated_at = ? WHERE id = ?", [
      now,
      now,
      id,
    ]);
    this.closePositionGap(card, now);
  }

  deleteCardUnlessLocked(id: string): DeleteCardResult {
    const card = this.getCard(id);
    if (card.deleted_at) return "already_deleted";
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    this.run(
      `UPDATE cards SET deleted_at = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL
         AND (locked_by IS NULL OR locked_at IS NULL OR locked_at < ?)`,
      [now, now, id, cutoff],
    );
    if (this.db.changes() !== 1) return "locked";
    this.closePositionGap(card, now);
    return "deleted";
  }

  /** Move the cards below the deleted `card` up by one. */
  private closePositionGap(card: Card, now: string): void {
    this.run(
      `UPDATE cards SET position = position - 1, updated_at = ?
       WHERE column_id = ? AND position > ? AND deleted_at IS NULL`,
      [now, card.column_id, card.position]
    );
  }

  /** Unlike the core, tolerates a lock that expired: a tab can be frozen, or wait
   * for one that is, for longer than a lease. */
  discardEmptyCard(id: string, holder: string, expectedUpdatedAt: string): void {
    const card = this.getCard(id);
    if (!this.isUntouchedDraft(card, holder, expectedUpdatedAt)) {
      this.releaseCardLock(id, holder);
      return;
    }
    if (card.content.trim() !== "") {
      throw new Error("Cannot discard a card with content");
    }
    const now = this.now();

    this.run("DELETE FROM card_tags WHERE card_id = ?", [id]);
    this.run("DELETE FROM cards WHERE id = ?", [id]);
    // Compact positions
    this.run(
      `UPDATE cards SET position = position - 1, updated_at = ?
       WHERE column_id = ? AND position > ? AND deleted_at IS NULL`,
      [now, card.column_id, card.position],
    );
  }

  /** Whether nobody but `holder` has used the card since the given version. */
  private isUntouchedDraft(card: Card, holder: string, expectedUpdatedAt: string): boolean {
    if (this.hasLiveLock(card) && card.locked_by !== holder) return false;
    // Asked first: a score given in the same millisecond has the same version.
    if (card.score !== 0) return false;
    if (card.updated_at === expectedUpdatedAt) return true;
    // The version also changes when a card above comes or goes. With the lock
    // held all along, a draft that is still blank and unscored was only moved.
    return this.hasLiveLock(card) && !card.deleted_at && card.content.trim() === "";
  }

  restoreCard(id: string): Card {
    const card = this.getCard(id);
    if (!card.deleted_at) throw new Error("Card is not deleted");
    // Cards deleted with their column come back only with the column.
    if (card.deleted_with_column) {
      throw new Error(
        "Cannot restore card that was deleted with column. Restore the column instead."
      );
    }
    this.rejectDeletedColumn(card.column_id);
    const now = this.now();

    // Back to its original slot, clamped to the column's current tail.
    const maxPosition = this.db.selectValue(
      "SELECT COALESCE(MAX(position), -1) FROM cards WHERE column_id = ? AND deleted_at IS NULL",
      [card.column_id]
    ) as number;
    const tail = maxPosition + 1;
    const newPosition = Math.min(Math.max(card.position, 0), tail);

    this.run(
      `UPDATE cards SET position = position + 1, updated_at = ?
       WHERE column_id = ? AND position >= ? AND deleted_at IS NULL`,
      [now, card.column_id, newPosition]
    );
    this.run(
      "UPDATE cards SET deleted_at = NULL, position = ?, updated_at = ? WHERE id = ?",
      [newPosition, now, id]
    );

    return this.getCard(id);
  }

  getDeletedCards(deckId: string): Card[] {
    const rows = this.db.selectArrays(
      `SELECT c.id, c.column_id, c.content, c.score, c.position,
              c.created_at, c.updated_at, c.deleted_at, c.deleted_with_column,
              c.locked_by, c.locked_at
       FROM cards c
       JOIN columns col ON c.column_id = col.id
       WHERE col.deck_id = ? AND c.deleted_at IS NOT NULL
       ORDER BY c.deleted_at DESC`,
      [deckId]
    );
    return rows.map((row) => this.rowToCard(row));
  }

  // ========================================
  // Tag Operations (internal)
  // ========================================

  private extractTags(content: string): string[] {
    const re = new RegExp(TAG_PATTERN, "g");
    const tags: string[] = [];
    let match;
    while ((match = re.exec(content)) !== null) {
      tags.push(match[1]);
    }
    return tags;
  }

  private syncCardTags(cardId: string, content: string): void {
    const tags = this.extractTags(content);

    // Clear existing tags
    this.run("DELETE FROM card_tags WHERE card_id = ?", [cardId]);

    // Add new tags
    for (const tagName of tags) {
      // Get or create tag
      let tagId = this.db.selectValue("SELECT id FROM tags WHERE name = ?", [tagName]);
      if (tagId === undefined) {
        tagId = ulid();
        this.run("INSERT INTO tags (id, name) VALUES (?, ?)", [tagId, tagName]);
      }

      // Associate tag with card
      this.run("INSERT OR IGNORE INTO card_tags (card_id, tag_id) VALUES (?, ?)", [
        cardId,
        tagId,
      ]);
    }
  }

  // ========================================
  // Tag Operations (public)
  // ========================================

  getDeckSnapshot(deckId: string): DeckContents {
    const columns = this.getColumnsByDeck(deckId);
    return {
      columns,
      cardsByColumn: Object.fromEntries(columns.map(({ id }) => [id, this.getCardsByColumn(id)])),
      tags: this.getTagsByDeck(deckId),
    };
  }

  getTagsByDeck(deckId: string): Tag[] {
    const rows = this.db.selectArrays(
      `SELECT DISTINCT t.id, t.name
       FROM tags t
       JOIN card_tags ct ON t.id = ct.tag_id
       JOIN cards c ON ct.card_id = c.id
       JOIN columns col ON c.column_id = col.id
       WHERE col.deck_id = ? AND c.deleted_at IS NULL AND col.deleted_at IS NULL
       ORDER BY t.name`,
      [deckId]
    );
    return rows.map((row) => this.rowToTag(row));
  }

  getCardsByTag(deckId: string, tagName: string): string[] {
    const rows = this.db.selectArrays(
      `SELECT c.id
       FROM cards c
       JOIN card_tags ct ON c.id = ct.card_id
       JOIN tags t ON ct.tag_id = t.id
       JOIN columns col ON c.column_id = col.id
       WHERE col.deck_id = ? AND t.name = ? AND c.deleted_at IS NULL AND col.deleted_at IS NULL`,
      [deckId, tagName]
    );
    return rows.map((row) => row[0] as string);
  }

  getTagSuggestions(deckId: string, prefix: string): Tag[] {
    const pattern = `${prefix}%`;
    const rows = this.db.selectArrays(
      `SELECT DISTINCT t.id, t.name
       FROM tags t
       JOIN card_tags ct ON t.id = ct.tag_id
       JOIN cards c ON ct.card_id = c.id
       JOIN columns col ON c.column_id = col.id
       WHERE col.deck_id = ? AND t.name LIKE ? AND c.deleted_at IS NULL AND col.deleted_at IS NULL
       ORDER BY t.name
       LIMIT 10`,
      [deckId, pattern]
    );
    return rows.map((row) => this.rowToTag(row));
  }

  // ========================================
  // Settings Operations
  // ========================================

  getSettings(key: string): string | null {
    const value = this.db.selectValue("SELECT value FROM settings WHERE key = ?", [key]);
    return (value as string | undefined) ?? null;
  }

  setSettings(key: string, value: string): void {
    const now = this.now();
    this.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, now]
    );
  }

  mergeSettings(key: string, changes: SettingsChange[]): void {
    const settings = parseSettingsObject(this.getSettings(key));
    applySettingsChanges(settings, changes);
    this.setSettings(key, JSON.stringify(settings));
  }

  // ========================================
  // Row Mappers
  // ========================================

  private rowToTag(row: unknown[]): Tag {
    return {
      id: row[0] as string,
      name: row[1] as string,
    };
  }

  private rowToDeck(row: unknown[]): Deck {
    return {
      id: row[0] as string,
      name: row[1] as string,
      sort_order: row[2] as string,
      created_at: row[3] as string,
      updated_at: row[4] as string,
    };
  }

  private rowToColumn(row: unknown[]): Column {
    return {
      id: row[0] as string,
      deck_id: row[1] as string,
      name: row[2] as string,
      position: row[3] as number,
      description: (row[4] as string | null) ?? null,
      private: (row[5] as number) === 1,
      created_at: row[6] as string,
      updated_at: row[7] as string,
      deleted_at: row[8] as string | null,
    };
  }

  private rowToCard(row: unknown[]): Card {
    return {
      id: row[0] as string,
      column_id: row[1] as string,
      content: row[2] as string,
      score: row[3] as number,
      position: row[4] as number,
      created_at: row[5] as string,
      updated_at: row[6] as string,
      deleted_at: row[7] as string | null,
      deleted_with_column: (row[8] as number) === 1,
      locked_by: (row[9] as string | null) ?? null,
      locked_at: (row[10] as string | null) ?? null,
    };
  }
}
