import sqlite3InitModule, {
  type Database,
  type SAHPoolUtil,
  type Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import { BROWSER_DATABASE } from "./browser-database";
import type { SavedBefore } from "./db-protocol";

/** The database, its journal and temporary files, with room to spare. */
const FILE_SLOTS = 6;
const RETRY_MS = 50;
/** Longer than it takes a closed or handed-off tab to let go of its files. */
const OPEN_TIMEOUT_MS = 5_000;

const VFS_OPTIONS = {
  name: BROWSER_DATABASE.vfs,
  directory: BROWSER_DATABASE.directory,
  initialCapacity: FILE_SLOTS,
  /** Documented, but missing in the package's types. */
  forceReinitIfPreviouslyFailed: true,
  // Without this, failing to get the files DELETES THE USER'S DATA.
  preserveOnInitFailure: true,
};

let sqlite: Promise<Sqlite3Static> | null = null;

/** Fetch and start SQLite. A tab that may have to open the database later calls
 * this on startup: by then the file could be out of reach. */
export function loadSqlite(): Promise<Sqlite3Static> {
  if (!sqlite) {
    // SQLite installs these OPFS backends on startup and warns when the page has
    // no COOP/COEP headers. The app does not use them, so skip the attempt.
    Object.assign(globalThis, {
      sqlite3ApiConfig: {
        disable: { vfs: { opfs: true, "opfs-vfs": true, "opfs-wl": true } },
      },
    });
    sqlite = sqlite3InitModule();
    // A later attempt may succeed.
    sqlite.catch(() => (sqlite = null));
  }
  return sqlite;
}

/** Open a database that lives in memory and is gone with its Worker. */
export async function openMemoryDatabase(): Promise<Database> {
  const sqlite3 = await loadSqlite();
  return new sqlite3.oo1.DB(":memory:");
}

export interface OpenedDatabase {
  db: Database;
  /** Close the database and let another tab open its files. */
  close(): void;
}

let pool: SAHPoolUtil | null = null;

/**
 * Open the database that is saved in the browser. Its files can be open in one
 * place at a time, so call this only while holding the leader lock. The tab
 * that held it before may still be letting go of them, hence the retries.
 */
export async function openBrowserDatabase(): Promise<OpenedDatabase> {
  const sqlite3 = await loadSqlite();
  const files = await acquireFiles(sqlite3);
  try {
    const db = new files.OpfsSAHPoolDb(BROWSER_DATABASE.file);
    return {
      db,
      close() {
        db.close();
        files.pauseVfs();
      },
    };
  } catch (error) {
    files.pauseVfs();
    throw error;
  }
}

async function acquireFiles(sqlite3: Sqlite3Static): Promise<SAHPoolUtil> {
  const deadline = performance.now() + OPEN_TIMEOUT_MS;
  for (;;) {
    try {
      if (pool) {
        await pool.unpauseVfs();
      } else {
        pool = await sqlite3.installOpfsSAHPoolVfs(VFS_OPTIONS);
      }
      // The first start creates the slots one by one, so a tab closed during it
      // leaves too few of them to write a journal.
      await pool.reserveMinimumCapacity(FILE_SLOTS);
      return pool;
    } catch (error) {
      if (performance.now() > deadline) {
        // Kept, they would stop every other tab from opening the database.
        pool?.pauseVfs();
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
}

/** Files have this method in Workers only, so the DOM types leave it out. */
interface WorkerFileHandle extends FileSystemFileHandle {
  createSyncAccessHandle?(): Promise<{ close(): void }>;
}

/** What browsers throw where they do not allow storage, as in private windows. */
const UNSUPPORTED_ERRORS = new Set(["SecurityError", "NotSupportedError"]);

const errorName = (error: unknown) => (error as Error | null)?.name ?? "";

/**
 * Whether this browser can save the database and coordinate its tabs. Rejects
 * when that is unclear, or when it cannot although notes may have been saved
 * before: an empty database in their place would look as if they were gone.
 */
export async function canUseBrowserDatabase(savedBefore: SavedBefore): Promise<boolean> {
  const problem = await findStorageProblem();
  if (problem === null) return true;
  if (savedBefore === "unknown") {
    throw new Error(`The browser does not give access to its storage: ${problem}`);
  }
  if (savedBefore) {
    throw new Error(`The browser does not give access to your saved notes: ${problem}`);
  }
  console.warn("[db] Browser storage is unavailable:", problem);
  return false;
}

/** Why the browser cannot save the database, or null if it can. Rejects on
 * errors that say nothing about that, such as a full disk. */
async function findStorageProblem(): Promise<string | null> {
  if (!navigator.locks) return "Web Locks are not supported";
  if (typeof BroadcastChannel === "undefined") return "BroadcastChannel is not supported";
  if (!navigator.storage?.getDirectory) return "Browser storage is not supported";
  try {
    const root = await navigator.storage.getDirectory();
    if (await hasDatabase(root)) return null;
    return await tryStorage(root);
  } catch (error) {
    if (UNSUPPORTED_ERRORS.has(errorName(error))) return String(error);
    throw error;
  }
}

async function hasDatabase(root: FileSystemDirectoryHandle): Promise<boolean> {
  try {
    await root.getDirectoryHandle(BROWSER_DATABASE.directory);
    return true;
  } catch (error) {
    if (errorName(error) === "NotFoundError") return false;
    throw error;
  }
}

/** Some browsers expose the API but fail when it is used. */
async function tryStorage(root: FileSystemDirectoryHandle): Promise<string | null> {
  const name = `.jot-deck-probe-${crypto.randomUUID()}`;
  const file = (await root.getFileHandle(name, { create: true })) as WorkerFileHandle;
  try {
    if (!file.createSyncAccessHandle) return "Synchronous file access is not supported";
    (await file.createSyncAccessHandle()).close();
    return null;
  } finally {
    await root
      .removeEntry(name)
      .catch((error) => console.warn("[db] Failed to remove a test file:", error));
  }
}
