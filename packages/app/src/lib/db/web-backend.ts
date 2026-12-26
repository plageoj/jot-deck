/**
 * Database backend for the browser. SQLite runs in a Worker; this side only
 * forwards the calls.
 */

import {
  OPERATIONS,
  type DatabaseCommand,
  type OperationName,
} from "./db-protocol";
import type { DatabaseBackend } from "./types";
import { WorkerClient } from "./worker-client";

/** Start the database Worker and wait until its database is open. */
export async function openWebBackend(): Promise<DatabaseBackend> {
  const worker = new Worker(new URL("./db-worker.ts", import.meta.url), { type: "module" });
  const client = new WorkerClient(worker);
  await client.send({ type: "open" });
  return createWebBackend((command) => client.send(command));
}

// Reporters are child processes speaking over stdio (007-reporter-protocol.md),
// which the browser cannot spawn.
function rejectReporterWrite(): Promise<never> {
  return Promise.reject(new Error("Reporters are only available in the desktop app."));
}

// Only external processes are recorded in the change history, and none can
// reach the browser's database.
function rejectActivityWrite(): Promise<never> {
  return Promise.reject(new Error("External changes are only recorded in the desktop app."));
}

/** Build a backend that answers every SQL operation through `send`. */
export function createWebBackend(
  send: (command: DatabaseCommand) => Promise<unknown>,
): DatabaseBackend {
  const operations = Object.fromEntries(
    (Object.keys(OPERATIONS) as OperationName[]).map((operation) => [
      operation,
      (...args: unknown[]) => send({ type: "call", operation, args }),
    ]),
  ) as unknown as Pick<DatabaseBackend, OperationName>;

  return {
    ...operations,
    // The browser has no bundled bridge binary or real filesystem paths, so it
    // cannot produce a runnable config.
    generateMcpConfig: async () => null,
    listReporters: async () => [],
    listRunningReporters: async () => [],
    addReporter: rejectReporterWrite,
    updateReporter: rejectReporterWrite,
    removeReporter: rejectReporterWrite,
    startReporter: rejectReporterWrite,
    stopReporter: rejectReporterWrite,
    listActivity: async () => ({ changes: [], labels: {}, has_more: false }),
    restoreChanges: rejectActivityWrite,
    applyRestoreSteps: rejectActivityWrite,
  };
}
