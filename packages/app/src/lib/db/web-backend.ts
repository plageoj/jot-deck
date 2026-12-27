/**
 * Database backend for the browser. SQLite runs in a Worker; this side only
 * forwards the calls.
 */

import type { Card } from "../types";
import { isWebDemo } from "../webDemo";
import {
  OPERATIONS,
  type DatabaseCommand,
  type DatabaseStorage,
  type OperationName,
  type SavedBefore,
  type TabState,
  type WorkerInput,
} from "./db-protocol";
import { registerEditLockHolders, type EditLockHolders } from "./edit-lock-holders";
import type { DatabaseBackend, ReplaceContentResult } from "./types";
import { webDatabaseStatus } from "./web-database-status.svelte";
import { WorkerClient } from "./worker-client";

/** The demo saves nothing, and `?db=memory` gives development a database that
 * is empty again after a reload. */
function chooseStorage(): DatabaseStorage {
  const isMemory =
    isWebDemo() || new URLSearchParams(location.search).get("db") === "memory";
  return isMemory ? "memory" : "browser";
}

const SAVED_KEY = "jot-deck:saved-database";

/** Whether this browser has opened a saved database. Kept outside of it, to
 * notice when the browser no longer gives access to it. */
function wasSavedBefore(): SavedBefore {
  try {
    return localStorage.getItem(SAVED_KEY) !== null;
  } catch {
    // Not the same as absent: there may be notes behind the refusal.
    return "unknown";
  }
}

function rememberSaved(): void {
  try {
    localStorage.setItem(SAVED_KEY, "1");
  } catch {
    // localStorage unavailable — ignore
  }
}

function confirmLeaving(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

/** Reports changes by other tabs. One that comes before anybody listens is kept,
 * because the page may have read the data already. */
class ChangeSignal {
  private listener: (() => void) | null = null;
  private isMissed = false;

  readonly emit = (): void => {
    if (this.listener) this.listener();
    else this.isMissed = true;
  };

  readonly watch = (listener: () => void): (() => void) => {
    this.listener = listener;
    if (this.isMissed) listener();
    this.isMissed = false;
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  };
}

/** Start the database Worker and wait until its database is open, in this tab
 * or in another one. */
export async function openWebBackend(): Promise<DatabaseBackend> {
  const worker = new Worker(new URL("./db-worker.ts", import.meta.url), { type: "module" });
  const send = (message: WorkerInput) => worker.postMessage(message);
  const changes = new ChangeSignal();
  const client = new WorkerClient(worker, {
    onChange: changes.emit,
    onStatus: (status) => (webDatabaseStatus.current = status),
    onSavingChange: (isSaving) => {
      // Leaving now would lose the writes that wait in this tab.
      if (isSaving && webDatabaseStatus.current?.persistent) {
        addEventListener("beforeunload", confirmLeaving);
      } else {
        removeEventListener("beforeunload", confirmLeaving);
      }
    },
  });

  const tab: TabState = {
    visible: document.visibilityState === "visible",
    deckName: webDatabaseStatus.deckName,
  };
  const sendTab = () => send({ type: "tab", ...tab });
  const resume = () => send({ type: "resume" });
  document.addEventListener("visibilitychange", () => {
    tab.visible = document.visibilityState === "visible";
    sendTab();
    if (tab.visible) resume();
  });
  // The browser may have dropped messages while it had the page frozen, or kept
  // it for the back button.
  document.addEventListener("resume", resume);
  addEventListener("pageshow", (event) => {
    if (event.persisted) resume();
  });
  webDatabaseStatus.onDeckNameChange = (deckName) => {
    tab.deckName = deckName;
    sendTab();
  };

  sendTab();
  send({ type: "start", storage: chooseStorage(), savedBefore: wasSavedBefore() });
  await client.send({ type: "open" });
  // Asks the browser not to evict the data when it runs short of space.
  if (webDatabaseStatus.current?.persistent) {
    rememberSaved();
    navigator.storage.persist().catch(() => {});
  }
  return {
    ...createWebBackend((command) => client.send(command), await findLockHolders()),
    watchChanges: changes.watch,
    isTemporary: () => !webDatabaseStatus.current?.persistent,
  };
}

/** Without them, the edit locks of closed tabs last until their lease ends. */
async function findLockHolders(): Promise<EditLockHolders | undefined> {
  // A database in memory has no other tabs.
  if (!webDatabaseStatus.current?.persistent) return undefined;
  try {
    return await registerEditLockHolders(navigator.locks);
  } catch (error) {
    console.warn("[db] Failed to register this tab as a lock holder:", error);
    return undefined;
  }
}

/** A call that took this long waited for a leader that did not answer. */
const LONG_WAIT_MS = 2_000;

/** The operations that save under the caller's edit lock. Their first two
 * arguments are the card and the holder of the lock. */
const LOCKED_CARD_OPERATIONS = [
  "updateCardContentCasOwned",
  "updateCardContentCasAndRelease",
] as const satisfies OperationName[];

type Call = (operation: OperationName, args: unknown[]) => Promise<unknown>;

/**
 * An edit lock can expire while its save waits for a leader that does not
 * answer. Take the lock again and repeat the save, so that it goes through on
 * its own after the recovery. Safe because the lock is refused if someone else
 * took it, and the save if the card changed.
 */
async function callWithCardLock(
  call: Call,
  operation: OperationName,
  args: unknown[],
): Promise<unknown> {
  const start = performance.now();
  try {
    return await call(operation, args);
  } catch (error) {
    if (performance.now() - start < LONG_WAIT_MS) throw error;
    await call("acquireCardLock", args.slice(0, 2));
    return call(operation, args);
  }
}

/** Release the edit lock of a card if the tab holding it is gone. Returns
 * whether it did. Naming the holder spares a lock taken in the meantime. */
async function releaseLeftLock(
  call: Call,
  holders: EditLockHolders,
  cardId: unknown,
): Promise<boolean> {
  try {
    const { locked_by } = (await call("getCard", [cardId])) as Card;
    if (!locked_by || !(await holders.isGone(locked_by))) return false;
    await call("releaseCardLock", [cardId, locked_by]);
    return true;
  } catch (error) {
    console.warn("[db] Failed to release the lock of a closed tab:", error);
    return false;
  }
}

/** Repeat an operation that a lock of a closed tab got in the way of. */
function ignoringLeftLocks(
  call: Call,
  holders: EditLockHolders,
): Partial<Record<OperationName, (...args: unknown[]) => Promise<unknown>>> {
  const retryIf =
    (operation: OperationName, isLocked: (result: unknown) => boolean) =>
    async (...args: unknown[]) => {
      const result = await call(operation, args);
      if (!isLocked(result) || !(await releaseLeftLock(call, holders, args[0]))) return result;
      return call(operation, args);
    };
  return {
    acquireCardLock: async (...args) => {
      try {
        return await call("acquireCardLock", args);
      } catch (error) {
        if (!(await releaseLeftLock(call, holders, args[0]))) throw error;
        return call("acquireCardLock", args);
      }
    },
    replaceCardContent: retryIf(
      "replaceCardContent",
      (result) => (result as ReplaceContentResult).status === "locked",
    ),
    deleteCardUnlessLocked: retryIf("deleteCardUnlessLocked", (result) => result === "locked"),
  };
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

/** Build a backend that answers every SQL operation through `send`. `holders`
 * is for a database shared with other tabs. */
export function createWebBackend(
  send: (command: DatabaseCommand) => Promise<unknown>,
  holders?: EditLockHolders,
): DatabaseBackend {
  const call: Call = (operation, args) => send({ type: "call", operation, args });
  const operations = Object.fromEntries(
    (Object.keys(OPERATIONS) as OperationName[]).map((operation) => [
      operation,
      (...args: unknown[]) => call(operation, args),
    ]),
  );
  for (const operation of LOCKED_CARD_OPERATIONS) {
    operations[operation] = (...args) => callWithCardLock(call, operation, args);
  }
  if (holders) Object.assign(operations, ignoringLeftLocks(call, holders));

  return {
    ...(operations as unknown as Pick<DatabaseBackend, OperationName>),
    ...(holders && { createLockHolder: holders.create }),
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
