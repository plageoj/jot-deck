import type { Database } from "@sqlite.org/sqlite-wasm";
import { DatabaseCoordinator, RELAY_CHANNEL, type DatabaseSession } from "./db-coordinator";
import {
  serializeError,
  type DatabaseRequest,
  type DatabaseResponse,
  type DatabaseStatus,
  type SavedBefore,
  type TabState,
  type WorkerInput,
  type WorkerOutput,
} from "./db-protocol";
import { deleteExpired } from "./sqlite-cleanup";
import { SqliteExecutor } from "./sqlite-executor";
import {
  canUseBrowserDatabase,
  loadSqlite,
  openBrowserDatabase,
  openMemoryDatabase,
  type OpenedDatabase,
} from "./sqlite-open";

/**
 * Answer requests against the database `openDatabase` returns, in the order
 * they arrive. The database is opened once, by the first request. The returned
 * function never rejects: a failure becomes an error response.
 */
export function createRequestHandler(
  openDatabase: () => Promise<Database>,
): (request: DatabaseRequest) => Promise<DatabaseResponse> {
  let opening: Promise<SqliteExecutor> | null = null;

  return async (request) => {
    try {
      opening ??= openDatabase().then((db) => new SqliteExecutor(db));
      const executor = await opening;
      const value =
        request.type === "call" ? executor.execute(request.operation, request.args) : undefined;
      return { id: request.id, ok: true, value };
    } catch (error) {
      return { id: request.id, ok: false, error: serializeError(error) };
    }
  };
}

/** Prepare an opened database for the leader, or close it again on failure. */
export function startSession({ db, close }: OpenedDatabase): DatabaseSession {
  try {
    const executor = new SqliteExecutor(db);
    try {
      deleteExpired(db);
    } catch (error) {
      // Housekeeping; the next leader tries again.
      console.warn("[db] Failed to delete expired items:", error);
    }
    return {
      execute: (operation, args) => executor.execute(operation, args),
      executeOnce: (key, operation, args) => executor.executeOnce(key, operation, args),
      revision: () => executor.revision,
      forgetClientsExcept: (clientIds) => executor.forgetClientsExcept(clientIds),
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}

/** What answers a tab's requests. */
interface DatabaseServer {
  request(request: DatabaseRequest): void;
  updateTab(tab: TabState): void;
  resume(): void;
}

async function canSave(savedBefore: SavedBefore): Promise<boolean> {
  const [isSupported] = await Promise.all([canUseBrowserDatabase(savedBefore), loadSqlite()]);
  return isSupported;
}

/** Rejects when it can neither save nor tell that the browser is unable to. */
async function startServer(
  { storage, savedBefore }: Extract<WorkerInput, { type: "start" }>,
  tab: TabState,
  post: (message: WorkerOutput) => void,
): Promise<DatabaseServer> {
  if (storage === "browser" && (await canSave(savedBefore))) {
    return new DatabaseCoordinator({
      openDatabase: async () => startSession(await openBrowserDatabase()),
      locks: navigator.locks,
      channel: new BroadcastChannel(RELAY_CHANNEL),
      post,
      tab,
    });
  }
  const handle = createRequestHandler(openMemoryDatabase);
  const status: DatabaseStatus = {
    persistent: false,
    blocked: null,
    openFailure: null,
    outdated: null,
  };
  post({ type: "status", status });
  return {
    request: (request) => void handle(request).then(post),
    updateTab: () => {},
    resume: () => {},
  };
}

/** Returns what handles the messages a Worker gets from its UI. */
export function createWorkerHandler(
  post: (message: WorkerOutput) => void,
): (message: WorkerInput) => void {
  let tab: TabState = { visible: true, deckName: null };
  let server: Promise<DatabaseServer> | null = null;

  return (message) => {
    switch (message.type) {
      case "start":
        server = startServer(message, tab, post);
        // Reported by the requests, which all wait for it.
        server.catch(() => {});
        break;
      case "tab":
        tab = message;
        server?.then((started) => started.updateTab(message)).catch(() => {});
        break;
      case "resume":
        server?.then((started) => started.resume()).catch(() => {});
        break;
      default:
        server?.then(
          (started) => started.request(message),
          (error) => post({ id: message.id, ok: false, error: serializeError(error) }),
        );
    }
  };
}
