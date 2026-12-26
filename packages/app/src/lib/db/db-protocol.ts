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
    ...args: Parameters<DatabaseBackend[K]>
  ) => Awaited<ReturnType<DatabaseBackend[K]>>;
};

/** Every operation a request may name. A `write` runs in its own transaction. */
export const OPERATIONS = {
  getAllDecks: "read",
  getDeck: "read",
  createDeck: "write",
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

/** `id` is unique across clients and matches a response to its request. */
export type DatabaseRequest = DatabaseCommand & { id: string };

export interface SerializedError {
  name: string;
  message: string;
}

export type DatabaseResponse =
  | { id: string; ok: true; value: unknown }
  | { id: string; ok: false; error: SerializedError };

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
