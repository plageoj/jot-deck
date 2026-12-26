/**
 * Messages between the UI and the code that owns the browser database.
 *
 * Everything here survives a structured clone, so the same messages work over
 * a Worker or a BroadcastChannel. Errors are carried as plain data because a
 * structured clone drops custom error names.
 */

import type { DatabaseBackend } from "./types";

/** Backend methods that need the desktop app, or that callers can do without. */
type NonSqlMethod =
  | "generateMcpConfig"
  | "listReporters"
  | "addReporter"
  | "updateReporter"
  | "removeReporter"
  | "startReporter"
  | "stopReporter"
  | "listRunningReporters"
  | "listActivity"
  | "restoreChanges"
  | "applyRestoreSteps"
  | "getDeckSnapshot";

export type OperationName = Exclude<keyof DatabaseBackend, NonSqlMethod>;

/** The backend methods answered with SQL, in their synchronous form. */
export type DatabaseOperations = {
  [K in OperationName]: (
    ...args: Parameters<Required<DatabaseBackend>[K]>
  ) => Awaited<ReturnType<Required<DatabaseBackend>[K]>>;
};

/** Every operation a request may name. A `write` runs in its own transaction. */
export const OPERATIONS = {
  getAllDecks: "read",
  getDeck: "read",
  createDeck: "write",
  ensureFirstDeck: "write",
  updateDeck: "write",
  deleteDeck: "write",
  getColumnsByDeck: "read",
  getColumn: "read",
  createColumn: "write",
  updateColumn: "write",
  moveColumn: "write",
  deleteColumn: "write",
  restoreColumn: "write",
  getDeletedColumns: "read",
  getCardsByColumn: "read",
  getCard: "read",
  createCard: "write",
  replaceCardContent: "write",
  acquireCardLock: "write",
  updateCardContentCas: "write",
  updateCardContentCasOwned: "write",
  updateCardContentCasAndRelease: "write",
  releaseCardLock: "write",
  updateCardScore: "write",
  moveCardToColumn: "write",
  moveCard: "write",
  deleteCard: "write",
  deleteCardUnlessLocked: "write",
  discardEmptyCard: "write",
  restoreCard: "write",
  getDeletedCards: "read",
  getTagsByDeck: "read",
  getCardsByTag: "read",
  getTagSuggestions: "read",
  getSettings: "read",
  setSettings: "write",
} as const satisfies Record<OperationName, "read" | "write">;

export type DatabaseCommand =
  /** Open the database, so a failure surfaces before the first operation. */
  | { type: "open" }
  | { type: "call"; operation: OperationName; args: unknown[] };

export function isWrite(command: DatabaseCommand): boolean {
  return command.type === "call" && OPERATIONS[command.operation] === "write";
}

/** `id` is unique across tabs and matches a response to its request. */
export type DatabaseRequest = DatabaseCommand & { id: string };

export interface SerializedError {
  name: string;
  message: string;
}

export type DatabaseOutcome =
  | { ok: true; value?: unknown }
  | { ok: false; error: SerializedError };

export type DatabaseResponse = DatabaseOutcome & { id: string };

/** `browser` survives a reload and is shared by every tab; `memory` belongs to
 * one tab and is gone with it. */
export type DatabaseStorage = "browser" | "memory";

/** Whether this browser has opened a saved database at some time. */
export type SavedBefore = boolean | "unknown";

/** What the UI sends to its Worker. `start` comes first, once. */
export type WorkerInput =
  | { type: "start"; storage: DatabaseStorage; savedBefore: SavedBefore }
  /** The state of the tab the Worker belongs to. */
  | ({ type: "tab" } & TabState)
  | DatabaseRequest;

export interface TabState {
  visible: boolean;
  /** Name of the deck on screen, shown to other tabs when this one hangs. */
  deckName: string | null;
}

/** What a Worker sends to its UI. */
export type WorkerOutput = { type: "status"; status: DatabaseStatus } | DatabaseResponse;

/** Everything about the database that the user may have to act on. */
export interface DatabaseStatus {
  /** False when closing the tab loses the data. */
  persistent: boolean;
  /** Requests are waiting because of the tab that has the database open. */
  blocked: {
    reason: "unresponsive" | "outdated";
    deckName: string | null;
  } | null;
  /** This tab failed to open the database, and no other tab has it open. Or it
   * has it open but cannot store a write, which it keeps retrying.
   * Without `isRetrying` it has given up, until another tab opens it or the UI
   * sends something. */
  openFailure: { message: string; isRetrying: boolean } | null;
  /** A newer app version runs in another tab. `cut-off`: that tab has the
   * database open, so this one can no longer save. */
  outdated: "still-saving" | "cut-off" | null;
}

export function serializeError(error: unknown): SerializedError {
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: "Error", message: String(error) };
}

export function deserializeError({ name, message }: SerializedError): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}
