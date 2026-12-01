export interface Deck {
  id: string;
  name: string;
  sort_order: string;
  created_at: string;
  updated_at: string;
}

export interface Column {
  id: string;
  deck_id: string;
  name: string;
  position: number;
  /** 1-line description of what goes in this column (classification axis).
   * Improves external agent routing accuracy (008-mcp-server.md §4.6). */
  description: string | null;
  /** When true, this column is excluded from all external write/MCP access
   * (008-mcp-server.md §4.5). */
  private: boolean;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/** Maximum length of a column description, in characters (code points). Keep
 * in sync with `MAX_COLUMN_DESCRIPTION_LENGTH` in crates/core/repository/query.rs. */
export const MAX_COLUMN_DESCRIPTION_LENGTH = 140;

/** Tag regex pattern source (without flags). Keep in sync with crates/core/repository/tag.rs */
export const TAG_PATTERN = String.raw`#([\w\u3040-\u309f\u30a0-\u30ff\u4e00-\u9faf]+)`;

/**
 * Where the cursor lands when a card enters edit mode: Vim `i` (start), `a`
 * (end), or a document offset restored from the card's last saved edit.
 */
export type EditEntry = "start" | "end" | number;

export interface Tag {
  id: string;
  name: string;
}

export interface Card {
  id: string;
  column_id: string;
  content: string;
  score: number;
  position: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  deleted_with_column: boolean;
  /** Editor currently occupying this card (002 §5.2): null = free,
   * "user" = hand edit, or a writer id (e.g. an AI connection). */
  locked_by: string | null;
  /** When the occupancy lock was taken; it expires after a lease (002 §5.2). */
  locked_at: string | null;
}

/** A registered Reporter (007-reporter-protocol.md §2.2): an external input
 * adapter the host spawns as a child process and pipes over stdio. Field names
 * are snake_case because this object is serialized straight into the Rust
 * `ReporterConfig` struct via Tauri. `deck_ids` / `deny` / `max_writes_per_min`
 * / `allowed_columns` are the per-Reporter auth scope (007 §2.3), edited in the
 * Reporters dialog and validated fail-closed by the host. */
export interface ReporterConfig {
  /** Stable ULID assigned by the host on add; empty when creating a new one. */
  reporter_id: string;
  /** Human-readable label shown in the registration UI. */
  name: string;
  /** Decks the Reporter may address; null = every deck. */
  deck_ids: string[] | null;
  /** Absolute path to the Reporter binary. */
  command: string;
  /** Command-line arguments passed to the binary. */
  args: string[];
  /** Extra environment variables for the child process. */
  env: Record<string, string>;
  /** Capabilities to disable (`append`/`edit`/`delete`/`structure`). */
  deny: string[];
  /** Per-Reporter write rate cap; null uses the host default. */
  max_writes_per_min: number | null;
  /** Write allowlist by column ULID (any of its decks); null = every
   * visible column. */
  allowed_columns: string[] | null;
}

export type TrashItem =
  | { type: "column"; id: string; column: Column; deletedAt: string }
  | {
      type: "card";
      id: string;
      card: Card;
      columnName: string;
      deletedAt: string;
    };
