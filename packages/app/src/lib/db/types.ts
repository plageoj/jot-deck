/**
 * Database abstraction types
 *
 * These interfaces define the contract for database operations,
 * allowing different implementations (Tauri/Rust or WASM SQLite).
 */

import type {
  ActivityPage,
  Card,
  ChangeValue,
  Column,
  Deck,
  ReporterConfig,
  RestoreReport,
  RestoreStep,
  RestoreStepsResult,
  Tag,
} from "../types";

export interface CreateDeckParams {
  name: string;
  sort_order?: string;
}

export interface CreateColumnParams {
  deck_id: string;
  name?: string;
  position?: number;
}

export interface CreateCardParams {
  column_id: string;
  content: string;
  position?: number;
}

/** Content for a deck that is created with its columns and cards. */
export interface DeckSeed {
  name: string;
  columns: { name: string; cards: string[] }[];
}

/** Outcome of `ensureFirstDeck`. */
export interface FirstDeck {
  /** All decks. */
  decks: Deck[];
  /** This call made the deck. True for one client even if several asked. */
  created: boolean;
}

/** One change to a stored settings object: the value at `path`, a list of
 * property names, or its removal when `value` is undefined. With `expected`,
 * even undefined, it is skipped if another value is stored by then. */
export interface SettingsChange {
  path: string[];
  value?: unknown;
  expected?: unknown;
}

/** Everything the board shows for one deck. */
export interface DeckContents {
  columns: Column[];
  cardsByColumn: Record<string, Card[]>;
  tags: Tag[];
  /** Cards whose current content was written by an external overwrite. Absent
   * on backends without external writers. */
  rewrittenCardIds?: string[];
}

/** Result of a conditional content write. A refusal is an expected outcome, not
 * an error; `card` is the stored card in every case. */
export interface ReplaceContentResult {
  /** `locked`: someone holds a live edit/stream lock, so a retry may succeed.
   * `changed`: the stored content is not the expected one.
   * `deleted`: the card is in the trash. */
  status: "applied" | "locked" | "changed" | "deleted";
  card: Card;
}

export type DeleteCardResult = "deleted" | "locked" | "already_deleted";

/**
 * Database backend interface
 *
 * All methods mirror the Tauri commands defined in lib.rs
 */
export interface DatabaseBackend {
  // Deck operations
  getAllDecks(): Promise<Deck[]>;
  getDeck(id: string): Promise<Deck>;
  createDeck(params: CreateDeckParams): Promise<Deck>;
  /** Create `seed` unless a deck exists, in one step. Optional: only backends that several clients start on at once offer it. */
  ensureFirstDeck?(seed: DeckSeed): Promise<FirstDeck>;
  updateDeck(
    id: string,
    name?: string,
    sortOrder?: string
  ): Promise<Deck>;
  deleteDeck(id: string): Promise<void>;

  // Column operations
  getColumnsByDeck(deckId: string): Promise<Column[]>;
  getColumn(id: string): Promise<Column>;
  createColumn(params: CreateColumnParams): Promise<Column>;
  /** `description: ""` clears it. `restore` marks an undo / redo writing back
   * a value the column had before, which skips the description length limit. */
  updateColumn(
    id: string,
    name?: string,
    description?: string,
    isPrivate?: boolean,
    restore?: boolean
  ): Promise<Column>;
  moveColumn(id: string, position: number): Promise<Column>;
  deleteColumn(id: string): Promise<void>;
  restoreColumn(id: string): Promise<Column>;
  getDeletedColumns(deckId: string): Promise<Column[]>;

  // Card operations
  getCardsByColumn(columnId: string): Promise<Card[]>;
  getCard(id: string): Promise<Card>;
  createCard(params: CreateCardParams): Promise<Card>;
  /** Replace the content only while it still equals `expectedContent` and nobody
   * holds a live lock. Used by undo/redo: unlike `updateCardContentCas`, moves
   * and score changes in between do not count as a conflict. */
  replaceCardContent(
    id: string,
    expectedContent: string,
    content: string,
  ): Promise<ReplaceContentResult>;
  acquireCardLock(id: string, holder: string): Promise<Card>;
  updateCardContentCas(
    id: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card>;
  updateCardContentCasOwned(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card>;
  updateCardContentCasAndRelease(
    id: string,
    holder: string,
    content: string,
    expectedUpdatedAt: string,
  ): Promise<Card>;
  releaseCardLock(id: string, holder: string): Promise<Card>;
  updateCardScore(id: string, delta: number): Promise<Card>;
  moveCardToColumn(id: string, columnId: string): Promise<Card>;
  moveCard(id: string, position: number): Promise<Card>;
  deleteCard(id: string): Promise<void>;
  /** Like `deleteCard`, but does nothing while someone holds a live lock on the
   * card, and reports refusals as a result. Used by undo/redo. */
  deleteCardUnlessLocked(id: string): Promise<DeleteCardResult>;
  /** Physically delete a still-empty card whose edit lock `holder` owns,
   * bypassing the trash. Used when a newly created card is dismissed. In the
   * browser, where the lock can expire while a tab waits or is frozen, the card
   * is left alone if others may have used it since `expectedUpdatedAt`. */
  discardEmptyCard(id: string, holder: string, expectedUpdatedAt: string): Promise<void>;
  restoreCard(id: string): Promise<Card>;
  getDeletedCards(deckId: string): Promise<Card[]>;

  /** A deck's columns, their cards and its tags as of one moment. Separate reads
   * could miss a card that another client moves between them. */
  getDeckSnapshot(deckId: string): Promise<DeckContents>;

  // Tag operations
  getTagsByDeck(deckId: string): Promise<Tag[]>;
  getCardsByTag(deckId: string, tagName: string): Promise<string[]>;
  getTagSuggestions(deckId: string, prefix: string): Promise<Tag[]>;

  // Settings operations (key/value JSON store; null when unset)
  getSettings(key: string): Promise<string | null>;
  setSettings(key: string, value: string): Promise<void>;
  /** Change parts of the JSON object stored under `key` and keep the rest as it
   * is. Optional: only backends that several clients use at once offer it. */
  mergeSettings?(key: string, changes: SettingsChange[]): Promise<void>;

  /** Whether the data is gone after a reload. Optional: it is not if left out. */
  isTemporary?(): boolean;

  /** A name to hold an edit lock under, by which the backend can tell when its
   * holder is gone. Optional: any unique name will do if left out. */
  createLockHolder?(): string;

  /** Call `listener` when another client changed the data. Returns how to stop.
   * Changes made since the backend was opened are reported at once. Optional:
   * the desktop app is told through Tauri events instead. */
  watchChanges?(listener: () => void): () => void;

  // MCP operations
  /** Generate a paste-ready `mcpServers` config snippet. It reaches every
   * local deck (no `JOT_DECK_DECK_ID` pin → 008-mcp-server.md).
   * Returns null when unavailable (e.g. the browser/WASM backend, which has no
   * bundled bridge binary or real filesystem paths).
   * `writeColumnIds` limits writes to those columns; reads stay open. */
  generateMcpConfig(writeColumnIds?: string[]): Promise<string | null>;

  // Reporter host operations (007-reporter-protocol.md). Desktop-only: the
  // browser/WASM backend cannot spawn child processes, so reads return empty
  // and writes reject.
  /** List every registered Reporter. */
  listReporters(): Promise<ReporterConfig[]>;
  /** Register a new Reporter; the host assigns and returns its `reporter_id`. */
  addReporter(config: ReporterConfig): Promise<ReporterConfig>;
  /** Update an existing Reporter registration in place (matched by id). */
  updateReporter(config: ReporterConfig): Promise<ReporterConfig>;
  /** Remove a Reporter registration (stopping it first if running). */
  removeReporter(reporterId: string): Promise<void>;
  /** Spawn a registered Reporter and start pumping its stdio. */
  startReporter(reporterId: string): Promise<void>;
  /** Stop a running Reporter. */
  stopReporter(reporterId: string): Promise<void>;
  /** Ids of Reporters currently running. */
  listRunningReporters(): Promise<string[]>;

  // Activity operations (008-mcp-server.md). Desktop-only: nothing writes to
  // the browser/WASM database from outside, so its history is always empty.
  /** The newest `limit` external writes to a deck, or to one card. */
  listActivity(deckId: string, cardId: string | null, limit: number): Promise<ActivityPage>;
  /** Restore external writes, newest first. `confirmed` is the current value the
   * user agreed to replace, for a single change that was edited since. */
  restoreChanges(changeIds: string[], confirmed?: ChangeValue): Promise<RestoreReport>;
  /** Undo or redo a restore. */
  applyRestoreSteps(steps: RestoreStep[]): Promise<RestoreStepsResult>;
}
