/**
 * WASM SQLite Backend Implementation
 *
 * Uses sql.js for in-browser SQLite support.
 * This enables e2e testing and future web version.
 *
 * The rules here (positions, soft deletion, tags, locks) are a separate
 * implementation of the Rust core: when the core changes, change this too.
 * Tables only external writes use (idempotency_keys, change_history) are absent.
 */

import initSqlJs, { type Database, type SqlValue } from "sql.js";
// Bundled from the same package, never a CDN: a binary whose version differs from
// the JS glue fails to initialize with a LinkError.
import sqlWasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import { ulid } from "ulid";
import {
  TAG_PATTERN,
  type Deck,
  type Column,
  type Card,
  type Tag,
  type ActivityPage,
  type ReporterConfig,
  type RestoreReport,
  type RestoreStepsResult,
} from "../types";
import type {
  DatabaseBackend,
  CreateDeckParams,
  CreateColumnParams,
  CreateCardParams,
  ReplaceContentResult,
  DeleteCardResult,
} from "./types";
import { columnDescriptionError } from "../columnRename";

const LOCK_LEASE_MS = 120_000;

// Type for a row of values from sql.js
type SqlRow = SqlValue[];

/**
 * WASM SQLite Backend
 *
 * Implements the same database operations as the Rust backend,
 * using sql.js for in-browser SQLite.
 */
export class WasmBackend implements DatabaseBackend {
  private db: Database | null = null;
  private initPromise: Promise<void> | null = null;

  /**
   * Initialize the database
   */
  async init(): Promise<void> {
    if (this.db) return;
    if (this.initPromise !== null) return this.initPromise;

    this.initPromise = this._doInit();
    return this.initPromise;
  }

  private async _doInit(): Promise<void> {
    const SQL = await initSqlJs({
      locateFile: () => sqlWasmUrl,
    });

    this.db = new SQL.Database();
    this.createSchema();
  }

  private createSchema(): void {
    if (!this.db) throw new Error("Database not initialized");

    // Enable foreign keys
    this.db.run("PRAGMA foreign_keys = ON");

    // Create tables matching the Rust schema
    this.db.run(`
      CREATE TABLE IF NOT EXISTS decks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order TEXT NOT NULL DEFAULT 'created_desc',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS columns (
        id TEXT PRIMARY KEY,
        deck_id TEXT NOT NULL,
        name TEXT NOT NULL,
        position INTEGER NOT NULL,
        description TEXT,
        private INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        FOREIGN KEY (deck_id) REFERENCES decks(id)
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS cards (
        id TEXT PRIMARY KEY,
        column_id TEXT NOT NULL,
        content TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT,
        deleted_with_column INTEGER NOT NULL DEFAULT 0,
        locked_by TEXT,
        locked_at TEXT,
        FOREIGN KEY (column_id) REFERENCES columns(id)
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS tags (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS card_tags (
        card_id TEXT NOT NULL,
        tag_id TEXT NOT NULL,
        PRIMARY KEY (card_id, tag_id),
        FOREIGN KEY (card_id) REFERENCES cards(id),
        FOREIGN KEY (tag_id) REFERENCES tags(id)
      )
    `);

    this.db.run(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);

    // Create indexes
    this.db.run("CREATE INDEX IF NOT EXISTS idx_columns_deck_id ON columns(deck_id)");
    this.db.run("CREATE INDEX IF NOT EXISTS idx_columns_deleted_at ON columns(deleted_at)");
    this.db.run("CREATE INDEX IF NOT EXISTS idx_cards_column_id ON cards(column_id)");
    this.db.run("CREATE INDEX IF NOT EXISTS idx_cards_deleted_at ON cards(deleted_at)");
    this.db.run("CREATE INDEX IF NOT EXISTS idx_card_tags_tag_id ON card_tags(tag_id)");
  }

  private ensureDb(): Database {
    if (!this.db) throw new Error("Database not initialized. Call init() first.");
    return this.db;
  }

  private now(): string {
    return new Date().toISOString();
  }

  // ========================================
  // Deck Operations
  // ========================================

  async getAllDecks(): Promise<Deck[]> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      "SELECT id, name, sort_order, created_at, updated_at FROM decks ORDER BY created_at DESC"
    );
    if (results.length === 0) return [];
    return results[0].values.map((row: SqlRow) => this.rowToDeck(row));
  }

  async getDeck(id: string): Promise<Deck> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      "SELECT id, name, sort_order, created_at, updated_at FROM decks WHERE id = ?",
      [id]
    );
    if (results.length === 0 || results[0].values.length === 0) {
      throw new Error(`Deck not found: ${id}`);
    }
    return this.rowToDeck(results[0].values[0]);
  }

  async createDeck(params: CreateDeckParams): Promise<Deck> {
    await this.init();
    const db = this.ensureDb();
    const id = ulid();
    const now = this.now();
    const sortOrder = params.sort_order || "created_desc";

    db.run(
      "INSERT INTO decks (id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [id, params.name, sortOrder, now, now]
    );

    return this.getDeck(id);
  }

  async updateDeck(
    id: string,
    name?: string,
    sortOrder?: string
  ): Promise<Deck> {
    await this.init();
    const db = this.ensureDb();
    const deck = await this.getDeck(id);
    const now = this.now();

    db.run(
      "UPDATE decks SET name = ?, sort_order = ?, updated_at = ? WHERE id = ?",
      [name ?? deck.name, sortOrder ?? deck.sort_order, now, id]
    );

    return this.getDeck(id);
  }

  async deleteDeck(id: string): Promise<void> {
    await this.init();
    const db = this.ensureDb();

    // Delete in order: card_tags, cards, columns, deck
    db.run(
      `DELETE FROM card_tags WHERE card_id IN (
        SELECT c.id FROM cards c
        JOIN columns col ON c.column_id = col.id
        WHERE col.deck_id = ?
      )`,
      [id]
    );
    db.run(
      `DELETE FROM cards WHERE column_id IN (
        SELECT id FROM columns WHERE deck_id = ?
      )`,
      [id]
    );
    db.run("DELETE FROM columns WHERE deck_id = ?", [id]);
    db.run("DELETE FROM decks WHERE id = ?", [id]);
  }

  // ========================================
  // Column Operations
  // ========================================

  async getColumnsByDeck(deckId: string): Promise<Column[]> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      `SELECT id, deck_id, name, position, description, private, created_at, updated_at, deleted_at
       FROM columns
       WHERE deck_id = ? AND deleted_at IS NULL
       ORDER BY position ASC`,
      [deckId]
    );
    if (results.length === 0) return [];
    return results[0].values.map((row: SqlRow) => this.rowToColumn(row));
  }

  async getColumn(id: string): Promise<Column> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      "SELECT id, deck_id, name, position, description, private, created_at, updated_at, deleted_at FROM columns WHERE id = ?",
      [id]
    );
    if (results.length === 0 || results[0].values.length === 0) {
      throw new Error(`Column not found: ${id}`);
    }
    return this.rowToColumn(results[0].values[0]);
  }

  async createColumn(params: CreateColumnParams): Promise<Column> {
    await this.init();
    const db = this.ensureDb();
    const id = ulid();
    const now = this.now();

    // Get column count for auto-naming
    const countResult = db.exec(
      "SELECT COUNT(*) FROM columns WHERE deck_id = ? AND deleted_at IS NULL",
      [params.deck_id]
    );
    const count = (countResult[0]?.values[0]?.[0] as number) ?? 0;
    const name = params.name || `Column ${count + 1}`;

    // Append by default; clamp an explicit position to [0, end] so an
    // out-of-range index never leaves a gap (mirrors jot-deck-core).
    const maxResult = db.exec(
      "SELECT COALESCE(MAX(position), -1) FROM columns WHERE deck_id = ? AND deleted_at IS NULL",
      [params.deck_id]
    );
    const nextPosition = ((maxResult[0]?.values[0]?.[0] as number) ?? -1) + 1;
    const position =
      params.position === undefined
        ? nextPosition
        : Math.min(Math.max(params.position, 0), nextPosition);
    if (position < nextPosition) {
      // Shift existing columns
      db.run(
        `UPDATE columns SET position = position + 1, updated_at = ?
         WHERE deck_id = ? AND position >= ? AND deleted_at IS NULL`,
        [now, params.deck_id, position]
      );
    }

    db.run(
      `INSERT INTO columns (id, deck_id, name, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, params.deck_id, name, position, now, now]
    );

    return this.getColumn(id);
  }

  async updateColumn(
    id: string,
    name?: string,
    description?: string,
    isPrivate?: boolean,
    restore?: boolean
  ): Promise<Column> {
    await this.init();
    const db = this.ensureDb();
    const current = await this.getColumn(id);
    const now = this.now();

    const newName = name ?? current.name;
    // Empty description string clears to NULL; undefined leaves it unchanged.
    const newDescription =
      description === undefined
        ? current.description
        : description === ""
          ? null
          : description;
    // Same limit as the Tauri command: a stored description passes unchanged,
    // and an undo / redo (`restore`) may write back an over-limit one.
    if (!restore && newDescription !== null && newDescription !== current.description) {
      const error = columnDescriptionError(newDescription);
      if (error) throw new Error(error);
    }
    const newPrivate = isPrivate ?? current.private;

    db.run(
      "UPDATE columns SET name = ?, description = ?, private = ?, updated_at = ? WHERE id = ?",
      [newName, newDescription, newPrivate ? 1 : 0, now, id]
    );

    return this.getColumn(id);
  }

  async moveColumn(id: string, position: number): Promise<Column> {
    await this.init();
    const db = this.ensureDb();
    const column = await this.getColumn(id);
    const now = this.now();
    const oldPosition = column.position;
    const maxResult = db.exec(
      "SELECT COALESCE(MAX(position), 0) FROM columns WHERE deck_id = ? AND deleted_at IS NULL",
      [column.deck_id]
    );
    // Clamp to [0, last] so an out-of-range index never leaves a gap
    position = Math.min(Math.max(position, 0), (maxResult[0]?.values[0]?.[0] as number) ?? 0);

    if (position === oldPosition) return column;

    if (position < oldPosition) {
      // Moving left: shift items in [position, oldPosition) right
      db.run(
        `UPDATE columns SET position = position + 1, updated_at = ?
         WHERE deck_id = ? AND position >= ? AND position < ? AND deleted_at IS NULL`,
        [now, column.deck_id, position, oldPosition]
      );
    } else {
      // Moving right: shift items in (oldPosition, position] left
      db.run(
        `UPDATE columns SET position = position - 1, updated_at = ?
         WHERE deck_id = ? AND position > ? AND position <= ? AND deleted_at IS NULL`,
        [now, column.deck_id, oldPosition, position]
      );
    }

    db.run("UPDATE columns SET position = ?, updated_at = ? WHERE id = ?", [
      position,
      now,
      id,
    ]);

    return this.getColumn(id);
  }

  async deleteColumn(id: string): Promise<void> {
    await this.init();
    const db = this.ensureDb();
    const column = await this.getColumn(id);
    const now = this.now();

    // Soft delete the column
    db.run("UPDATE columns SET deleted_at = ?, updated_at = ? WHERE id = ?", [
      now,
      now,
      id,
    ]);

    // Soft delete all cards in the column, marking them as deleted_with_column
    db.run(
      `UPDATE cards SET deleted_at = ?, deleted_with_column = 1, updated_at = ?
       WHERE column_id = ? AND deleted_at IS NULL`,
      [now, now, id]
    );

    // Compact positions
    db.run(
      `UPDATE columns SET position = position - 1, updated_at = ?
       WHERE deck_id = ? AND position > ? AND deleted_at IS NULL`,
      [now, column.deck_id, column.position]
    );
  }

  async restoreColumn(id: string): Promise<Column> {
    await this.init();
    const db = this.ensureDb();
    const column = await this.getColumn(id);
    const now = this.now();

    // Get max position
    const maxResult = db.exec(
      "SELECT COALESCE(MAX(position), -1) FROM columns WHERE deck_id = ? AND deleted_at IS NULL",
      [column.deck_id]
    );
    const newPosition = ((maxResult[0]?.values[0]?.[0] as number) ?? -1) + 1;

    // Restore column
    db.run(
      "UPDATE columns SET deleted_at = NULL, position = ?, updated_at = ? WHERE id = ?",
      [newPosition, now, id]
    );

    // Restore cards that were deleted with the column
    db.run(
      `UPDATE cards SET deleted_at = NULL, deleted_with_column = 0, updated_at = ?
       WHERE column_id = ? AND deleted_with_column = 1`,
      [now, id]
    );

    return this.getColumn(id);
  }

  async getDeletedColumns(deckId: string): Promise<Column[]> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      `SELECT id, deck_id, name, position, description, private, created_at, updated_at, deleted_at
       FROM columns
       WHERE deck_id = ? AND deleted_at IS NOT NULL
       ORDER BY deleted_at DESC`,
      [deckId]
    );
    if (results.length === 0) return [];
    return results[0].values.map((row: SqlRow) => this.rowToColumn(row));
  }

  // ========================================
  // Card Operations
  // ========================================

  async getCardsByColumn(columnId: string): Promise<Card[]> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      `SELECT id, column_id, content, score, position, created_at, updated_at, deleted_at, deleted_with_column, locked_by, locked_at
       FROM cards
       WHERE column_id = ? AND deleted_at IS NULL
       ORDER BY position ASC`,
      [columnId]
    );
    if (results.length === 0) return [];
    return results[0].values.map((row: SqlRow) => this.rowToCard(row));
  }

  async getCard(id: string): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      `SELECT id, column_id, content, score, position, created_at, updated_at, deleted_at, deleted_with_column, locked_by, locked_at
       FROM cards WHERE id = ?`,
      [id]
    );
    if (results.length === 0 || results[0].values.length === 0) {
      throw new Error(`Card not found: ${id}`);
    }
    return this.rowToCard(results[0].values[0]);
  }

  async createCard(params: CreateCardParams): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    const id = ulid();
    const now = this.now();

    // Append by default; clamp an explicit position to [0, end] so an
    // out-of-range index never leaves a gap (mirrors jot-deck-core).
    const maxResult = db.exec(
      "SELECT COALESCE(MAX(position), -1) FROM cards WHERE column_id = ? AND deleted_at IS NULL",
      [params.column_id]
    );
    const nextPosition = ((maxResult[0]?.values[0]?.[0] as number) ?? -1) + 1;
    const position =
      params.position === undefined
        ? nextPosition
        : Math.min(Math.max(params.position, 0), nextPosition);
    if (position < nextPosition) {
      // Shift existing cards
      db.run(
        `UPDATE cards SET position = position + 1, updated_at = ?
         WHERE column_id = ? AND position >= ? AND deleted_at IS NULL`,
        [now, params.column_id, position]
      );
    }

    db.run(
      `INSERT INTO cards (id, column_id, content, score, position, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, ?)`,
      [id, params.column_id, params.content, position, now, now]
    );

    // Sync tags
    await this.syncCardTags(id, params.content);

    return this.getCard(id);
  }

  async replaceCardContent(
    id: string,
    expectedContent: string,
    content: string,
  ): Promise<ReplaceContentResult> {
    const card = await this.getCard(id);
    if (card.deleted_at) return { status: "deleted", card };
    if (this.hasLiveLock(card)) return { status: "locked", card };
    if (card.content !== expectedContent) return { status: "changed", card };

    const updated = await this.updateCardContentCas(id, content, card.updated_at);
    return { status: "applied", card: updated };
  }

  private hasLiveLock(card: Card): boolean {
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    return !!card.locked_by && !!card.locked_at && card.locked_at >= cutoff;
  }

  async acquireCardLock(id: string, holder: string): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    db.run(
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
    if (db.getRowsModified() !== 1) {
      const card = await this.getCard(id);
      throw new Error(`Card is locked by ${card.locked_by ?? "another editor"}`);
    }
    return this.getCard(id);
  }

  async updateCardContentCas(
    id: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    let applied = false;
    db.run("BEGIN");
    try {
      // Mirrors the Rust core: a live occupancy lock (stream or hand edit) blocks the write.
      db.run(
        `UPDATE cards SET content = ?, updated_at = ?
         WHERE id = ? AND updated_at = ? AND deleted_at IS NULL
           AND (locked_by IS NULL OR locked_at IS NULL OR locked_at < ?)`,
        [content, now, id, expectedUpdatedAt, cutoff],
      );
      applied = db.getRowsModified() === 1;
      if (applied) await this.syncCardTags(id, content);
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }

    const card = await this.getCard(id);
    if (applied) return card;
    if (card.deleted_at) throw new Error("Cannot update deleted card");
    // Like the core, report the lock first: re-reading does not help while it is held.
    if (card.locked_by && card.locked_at && card.locked_at >= cutoff) {
      throw new Error(`Card is locked by ${card.locked_by}`);
    }
    throw new Error("Card was modified since it was read");
  }

  async updateCardContentCasOwned(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    return this.updateCardContentWithLease(
      db,
      id,
      holder,
      content,
      expectedUpdatedAt,
      false,
    );
  }

  async updateCardContentCasAndRelease(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card> {
    await this.init();
    return this.updateCardContentWithLease(
      this.ensureDb(),
      id,
      holder,
      content,
      expectedUpdatedAt,
      true,
    );
  }

  /**
   * Match the core contract: verify the current owner, unexpired lease, and CAS
   * version in the write itself. Tag synchronization shares the transaction.
   */
  private async updateCardContentWithLease(
    db: Database,
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
    release: boolean,
  ): Promise<Card> {
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    db.run("BEGIN");
    try {
      db.run(
        `UPDATE cards
         SET content = ?, updated_at = ?, locked_at = ${release ? "NULL" : "?"}${release ? ", locked_by = NULL" : ""}
         WHERE id = ? AND locked_by = ? AND updated_at = ? AND deleted_at IS NULL
           AND locked_at >= ?`,
        release
          ? [content, now, id, holder, expectedUpdatedAt, cutoff]
          : [content, now, now, id, holder, expectedUpdatedAt, cutoff],
      );
      if (db.getRowsModified() !== 1) {
        throw new Error("Card edit lock is not held, has expired, or the card was modified");
      }
      await this.syncCardTags(id, content);
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
    return this.getCard(id);
  }

  async releaseCardLock(id: string, holder: string): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    db.run(
      "UPDATE cards SET locked_by = NULL, locked_at = NULL WHERE id = ? AND locked_by = ?",
      [id, holder],
    );
    return this.getCard(id);
  }

  async updateCardScore(id: string, delta: number): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    const now = this.now();

    db.run(
      "UPDATE cards SET score = score + ?, updated_at = ? WHERE id = ?",
      [delta, now, id]
    );

    return this.getCard(id);
  }

  async moveCardToColumn(id: string, columnId: string): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    const card = await this.getCard(id);
    const now = this.now();

    // Compact positions in old column
    db.run(
      `UPDATE cards SET position = position - 1, updated_at = ?
       WHERE column_id = ? AND position > ? AND deleted_at IS NULL`,
      [now, card.column_id, card.position]
    );

    // Get max position in new column
    const maxResult = db.exec(
      "SELECT COALESCE(MAX(position), -1) FROM cards WHERE column_id = ? AND deleted_at IS NULL",
      [columnId]
    );
    const newPosition = ((maxResult[0]?.values[0]?.[0] as number) ?? -1) + 1;

    // Move card
    db.run(
      "UPDATE cards SET column_id = ?, position = ?, updated_at = ? WHERE id = ?",
      [columnId, newPosition, now, id]
    );

    return this.getCard(id);
  }

  async moveCard(id: string, position: number): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    const card = await this.getCard(id);
    const now = this.now();
    const oldPosition = card.position;
    const maxResult = db.exec(
      "SELECT COALESCE(MAX(position), 0) FROM cards WHERE column_id = ? AND deleted_at IS NULL",
      [card.column_id]
    );
    // Clamp to [0, last] so an out-of-range index never leaves a gap
    position = Math.min(Math.max(position, 0), (maxResult[0]?.values[0]?.[0] as number) ?? 0);

    if (position === oldPosition) return card;

    if (position < oldPosition) {
      // Moving up: shift items in [position, oldPosition) down
      db.run(
        `UPDATE cards SET position = position + 1, updated_at = ?
         WHERE column_id = ? AND position >= ? AND position < ? AND deleted_at IS NULL`,
        [now, card.column_id, position, oldPosition]
      );
    } else {
      // Moving down: shift items in (oldPosition, position] up
      db.run(
        `UPDATE cards SET position = position - 1, updated_at = ?
         WHERE column_id = ? AND position > ? AND position <= ? AND deleted_at IS NULL`,
        [now, card.column_id, oldPosition, position]
      );
    }

    db.run("UPDATE cards SET position = ?, updated_at = ? WHERE id = ?", [
      position,
      now,
      id,
    ]);

    return this.getCard(id);
  }

  async deleteCard(id: string): Promise<void> {
    await this.init();
    const db = this.ensureDb();
    const card = await this.getCard(id);
    const now = this.now();

    // Soft delete the card
    db.run("UPDATE cards SET deleted_at = ?, updated_at = ? WHERE id = ?", [
      now,
      now,
      id,
    ]);
    this.closePositionGap(db, card, now);
  }

  async deleteCardUnlessLocked(id: string): Promise<DeleteCardResult> {
    const card = await this.getCard(id);
    if (card.deleted_at) return "already_deleted";
    const db = this.ensureDb();
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();
    // The lock is checked by the write itself, so a lock taken after the read
    // above still blocks it.
    db.run(
      `UPDATE cards SET deleted_at = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL
         AND (locked_by IS NULL OR locked_at IS NULL OR locked_at < ?)`,
      [now, now, id, cutoff],
    );
    if (db.getRowsModified() !== 1) return "locked";
    this.closePositionGap(db, card, now);
    return "deleted";
  }

  /** Move the cards below the deleted `card` up by one. */
  private closePositionGap(db: Database, card: Card, now: string): void {
    db.run(
      `UPDATE cards SET position = position - 1, updated_at = ?
       WHERE column_id = ? AND position > ? AND deleted_at IS NULL`,
      [now, card.column_id, card.position]
    );
  }

  async discardEmptyCard(id: string, holder: string): Promise<void> {
    await this.init();
    const db = this.ensureDb();
    const card = await this.getCard(id);
    if (card.deleted_at) throw new Error("Cannot discard deleted card");
    if (card.content.trim() !== "") {
      throw new Error("Cannot discard a card with content");
    }
    const now = this.now();
    const cutoff = new Date(Date.now() - LOCK_LEASE_MS).toISOString();

    db.run("BEGIN");
    try {
      db.run("DELETE FROM card_tags WHERE card_id = ?", [id]);
      // Holder, live lease and unchanged blank content are all re-checked by
      // the delete itself, so a card saved or re-locked meanwhile survives.
      db.run(
        `DELETE FROM cards
         WHERE id = ? AND locked_by = ? AND locked_at >= ? AND content = ?
           AND deleted_at IS NULL`,
        [id, holder, cutoff, card.content],
      );
      if (db.getRowsModified() !== 1) {
        throw new Error("Card edit lock is not held, has expired, or the card was modified");
      }
      // Compact positions
      db.run(
        `UPDATE cards SET position = position - 1, updated_at = ?
         WHERE column_id = ? AND position > ? AND deleted_at IS NULL`,
        [now, card.column_id, card.position],
      );
      db.run("COMMIT");
    } catch (error) {
      db.run("ROLLBACK");
      throw error;
    }
  }

  async restoreCard(id: string): Promise<Card> {
    await this.init();
    const db = this.ensureDb();
    const card = await this.getCard(id);
    if (!card.deleted_at) throw new Error("Card is not deleted");
    // Cards deleted with their column come back only with the column.
    if (card.deleted_with_column) {
      throw new Error(
        "Cannot restore card that was deleted with column. Restore the column instead."
      );
    }
    const now = this.now();

    // Back to its original slot, clamped to the column's current tail.
    const maxResult = db.exec(
      "SELECT COALESCE(MAX(position), -1) FROM cards WHERE column_id = ? AND deleted_at IS NULL",
      [card.column_id]
    );
    const tail = ((maxResult[0]?.values[0]?.[0] as number) ?? -1) + 1;
    const newPosition = Math.min(Math.max(card.position, 0), tail);

    db.run(
      `UPDATE cards SET position = position + 1, updated_at = ?
       WHERE column_id = ? AND position >= ? AND deleted_at IS NULL`,
      [now, card.column_id, newPosition]
    );
    db.run(
      "UPDATE cards SET deleted_at = NULL, position = ?, updated_at = ? WHERE id = ?",
      [newPosition, now, id]
    );

    return this.getCard(id);
  }

  async getDeletedCards(deckId: string): Promise<Card[]> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      `SELECT c.id, c.column_id, c.content, c.score, c.position,
              c.created_at, c.updated_at, c.deleted_at, c.deleted_with_column,
              c.locked_by, c.locked_at
       FROM cards c
       JOIN columns col ON c.column_id = col.id
       WHERE col.deck_id = ? AND c.deleted_at IS NOT NULL
       ORDER BY c.deleted_at DESC`,
      [deckId]
    );
    if (results.length === 0) return [];
    return results[0].values.map((row: SqlRow) => this.rowToCard(row));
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

  private async syncCardTags(cardId: string, content: string): Promise<void> {
    const db = this.ensureDb();
    const tags = this.extractTags(content);

    // Clear existing tags
    db.run("DELETE FROM card_tags WHERE card_id = ?", [cardId]);

    // Add new tags
    for (const tagName of tags) {
      // Get or create tag
      let tagId: string;
      const existingTag = db.exec("SELECT id FROM tags WHERE name = ?", [
        tagName,
      ]);
      if (existingTag.length > 0 && existingTag[0].values.length > 0) {
        tagId = existingTag[0].values[0][0] as string;
      } else {
        tagId = ulid();
        db.run("INSERT INTO tags (id, name) VALUES (?, ?)", [tagId, tagName]);
      }

      // Associate tag with card
      db.run("INSERT OR IGNORE INTO card_tags (card_id, tag_id) VALUES (?, ?)", [
        cardId,
        tagId,
      ]);
    }
  }

  // ========================================
  // Tag Operations (public)
  // ========================================

  async getTagsByDeck(deckId: string): Promise<Tag[]> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      `SELECT DISTINCT t.id, t.name
       FROM tags t
       JOIN card_tags ct ON t.id = ct.tag_id
       JOIN cards c ON ct.card_id = c.id
       JOIN columns col ON c.column_id = col.id
       WHERE col.deck_id = ? AND c.deleted_at IS NULL AND col.deleted_at IS NULL
       ORDER BY t.name`,
      [deckId]
    );
    if (results.length === 0) return [];
    return results[0].values.map((row: SqlRow) => this.rowToTag(row));
  }

  async getCardsByTag(deckId: string, tagName: string): Promise<string[]> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec(
      `SELECT c.id
       FROM cards c
       JOIN card_tags ct ON c.id = ct.card_id
       JOIN tags t ON ct.tag_id = t.id
       JOIN columns col ON c.column_id = col.id
       WHERE col.deck_id = ? AND t.name = ? AND c.deleted_at IS NULL AND col.deleted_at IS NULL`,
      [deckId, tagName]
    );
    if (results.length === 0) return [];
    return results[0].values.map((row: SqlRow) => row[0] as string);
  }

  async getTagSuggestions(deckId: string, prefix: string): Promise<Tag[]> {
    await this.init();
    const db = this.ensureDb();
    const pattern = `${prefix}%`;
    const results = db.exec(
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
    if (results.length === 0) return [];
    return results[0].values.map((row: SqlRow) => this.rowToTag(row));
  }

  // ========================================
  // Settings Operations
  // ========================================

  async getSettings(key: string): Promise<string | null> {
    await this.init();
    const db = this.ensureDb();
    const results = db.exec("SELECT value FROM settings WHERE key = ?", [key]);
    if (results.length === 0 || results[0].values.length === 0) return null;
    return results[0].values[0][0] as string;
  }

  async setSettings(key: string, value: string): Promise<void> {
    await this.init();
    const db = this.ensureDb();
    const now = this.now();
    db.run(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, now]
    );
  }

  // ========================================
  // MCP Operations
  // ========================================

  async generateMcpConfig(): Promise<string | null> {
    // The browser backend has no bundled bridge binary or real filesystem
    // paths, so it cannot produce a runnable config. MCP is a desktop feature.
    return null;
  }

  // ========================================
  // Reporter Host Operations
  // ========================================

  // Reporters are spawned child processes over stdio (007-reporter-protocol.md),
  // which the browser cannot do. Reads return empty; writes reject.
  async listReporters(): Promise<ReporterConfig[]> {
    return [];
  }

  async listRunningReporters(): Promise<string[]> {
    return [];
  }

  async addReporter(): Promise<ReporterConfig> {
    throw new Error("Reporters are only available in the desktop app.");
  }

  async updateReporter(): Promise<ReporterConfig> {
    throw new Error("Reporters are only available in the desktop app.");
  }

  async removeReporter(): Promise<void> {
    throw new Error("Reporters are only available in the desktop app.");
  }

  async startReporter(): Promise<void> {
    throw new Error("Reporters are only available in the desktop app.");
  }

  async stopReporter(): Promise<void> {
    throw new Error("Reporters are only available in the desktop app.");
  }

  // ========================================
  // Activity Operations
  // ========================================

  // Only external processes are recorded in the change history, and none can
  // reach the browser's database.
  async listActivity(): Promise<ActivityPage> {
    return { changes: [], labels: {}, has_more: false };
  }

  async restoreChanges(): Promise<RestoreReport> {
    throw new Error("External changes are only recorded in the desktop app.");
  }

  async applyRestoreSteps(): Promise<RestoreStepsResult> {
    throw new Error("External changes are only recorded in the desktop app.");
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
