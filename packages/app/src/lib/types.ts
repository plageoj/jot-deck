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
   * Improves external agent routing accuracy (008-mcp-server.md). */
  description: string | null;
  /** When true, this column is excluded from all external write/MCP access
   * (008-mcp-server.md). */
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

/** What the page needs from the open card editor, which owns the unsaved text. */
export interface OpenEditor {
  /** Save and close. False if saving failed. */
  exit: () => Promise<boolean>;
  hasUnsavedChanges: () => boolean;
}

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
  /** Editor currently occupying this card (002): null = free,
   * "user" = hand edit, or a writer id (e.g. an AI connection). */
  locked_by: string | null;
  /** When the occupancy lock was taken; it expires after a lease (002). */
  locked_at: string | null;
}

/** A registered Reporter (007-reporter-protocol.md): an external input
 * adapter the host spawns as a child process and pipes over stdio. Field names
 * are snake_case because this object is serialized straight into the Rust
 * `ReporterConfig` struct via Tauri. `deck_ids` / `deny` / `max_writes_per_min`
 * / `allowed_columns` are the per-Reporter auth scope (007), edited in the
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

/** An external writer (MCP connection or Reporter) as recorded in the history. */
export interface ChangeAuthor {
  source: "mcp" | "reporter";
  /** Bridge connection id for MCP, registration id for a Reporter. */
  id: string;
  /** Name the MCP client reported; `null` for Reporters. */
  label: string | null;
}

export type ChangeOp =
  | "append_card"
  | "patch_card"
  | "stream_card"
  | "move_card"
  | "delete_card"
  | "create_column"
  | "update_column"
  | "move_column";

/** Attributes an external write touched. Which ones are present depends on the
 * operation; the shapes are listed on `ChangeOp` in crates/core/repository/history.rs. */
export type ChangeValue = Record<string, string | number | boolean | null>;

/** One recorded external write (008-mcp-server.md). */
export interface ChangeRecord {
  id: string;
  deck_id: string;
  target_kind: "card" | "column";
  target_id: string;
  op: ChangeOp;
  before: ChangeValue | null;
  after: ChangeValue | null;
  author: ChangeAuthor;
  created_at: string;
}

export interface ActivityPage {
  /** Newest first. */
  changes: ChangeRecord[];
  /** Id → current card text (shortened) or column name, for everything
   * `changes` refers to that still exists. */
  labels: Record<string, string>;
  has_more: boolean;
}

/** What became of one change; see `RestoreOutcome` in crates/core/repository/restore.rs. */
export type RestoreOutcome =
  | { status: "restored"; placed_at_end: boolean }
  /** Edited since, or (`current.exposes`) agents could read it again. Pass
   * `current` back as the confirmation to restore anyway. */
  | { status: "changed"; current: ChangeValue }
  | { status: "already_restored" | "locked" | "in_trash" | "column_in_trash" | "unavailable" };

/** One write that undoes or redoes a restore. Opaque: stored and passed back. */
export type RestoreStep = { kind: string };

export interface RestoreReport {
  /** One per requested change, newest first. */
  results: ({ change_id: string } & RestoreOutcome)[];
  /** Steps that undo what was restored; empty when nothing was. */
  undo: RestoreStep[];
}

export type RestoreStepsResult =
  | { status: "applied"; inverse: RestoreStep[]; skipped: number }
  | { status: "locked" };

/** Shared `settings` key the MCP bridge reads to flag the `active` deck in
 * `list_decks` — a hint for agents, not a default (008-mcp-server.md).
 * Value: the deck ULID as JSON. Keep in sync with `setting::ACTIVE_DECK_KEY`
 * in crates/core. */
export const ACTIVE_DECK_SETTING_KEY = "active_deck_id";
