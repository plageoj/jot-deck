import type { Database } from "@sqlite.org/sqlite-wasm";

/**
 * The steps that build the browser database, oldest first. `user_version`
 * counts the steps a database has been through. Databases saved by earlier
 * versions of the app are still around, so only ever append a step.
 */
const MIGRATIONS: ((db: Database) => void)[] = [
  createAppTables,
  createAppliedWrites,
  createChangeCounter,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

/** Bring the database up to this app's schema, one transaction per step. */
export function migrateSchema(db: Database): void {
  db.exec("PRAGMA foreign_keys = ON");
  const version = db.selectValue("PRAGMA user_version") as number;
  if (version > SCHEMA_VERSION) {
    throw new Error(
      "Your notes were saved by a newer version of Jot Deck. Reload this tab to update the app.",
    );
  }
  for (let step = version; step < SCHEMA_VERSION; step++) {
    db.transaction("IMMEDIATE", () => {
      MIGRATIONS[step](db);
      db.exec(`PRAGMA user_version = ${step + 1}`);
    });
  }
}

/**
 * The last write of each tab and its outcome, so that a write sent again is
 * answered instead of applied again. One row per tab is enough because a tab
 * sends its next write only after the previous one was answered.
 */
function createAppliedWrites(db: Database): void {
  db.exec(`
    CREATE TABLE applied_writes (
      client_id TEXT PRIMARY KEY,
      write_number INTEGER NOT NULL,
      outcome TEXT NOT NULL
    )
  `);
}

/**
 * How many writes have changed the data. Saved, so that a tab can tell whether
 * it missed a change even after another tab took over the database.
 */
function createChangeCounter(db: Database): void {
  db.exec(`
    CREATE TABLE change_counter (revision INTEGER NOT NULL);
    INSERT INTO change_counter (revision) VALUES (0);
  `);
}

/**
 * The tables of the Rust core, except those only external writes use
 * (idempotency_keys, change_history).
 */
function createAppTables(db: Database): void {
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
