import type { Database } from "@sqlite.org/sqlite-wasm";

/**
 * Create the browser database's schema. It matches the Rust core's, except that
 * tables only external writes use (idempotency_keys, change_history) are absent.
 */
export function createSchema(db: Database): void {
  // Enable foreign keys
  db.exec("PRAGMA foreign_keys = ON");

  // Create tables matching the Rust schema
  db.exec(`
    CREATE TABLE IF NOT EXISTS decks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      sort_order TEXT NOT NULL DEFAULT 'created_desc',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  db.exec(`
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

  db.exec(`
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

  db.exec(`
    CREATE TABLE IF NOT EXISTS tags (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS card_tags (
      card_id TEXT NOT NULL,
      tag_id TEXT NOT NULL,
      PRIMARY KEY (card_id, tag_id),
      FOREIGN KEY (card_id) REFERENCES cards(id),
      FOREIGN KEY (tag_id) REFERENCES tags(id)
    )
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  // Create indexes
  db.exec("CREATE INDEX IF NOT EXISTS idx_columns_deck_id ON columns(deck_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_columns_deleted_at ON columns(deleted_at)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_cards_column_id ON cards(column_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_cards_deleted_at ON cards(deleted_at)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_card_tags_tag_id ON card_tags(tag_id)");
}
