import sqlite3InitModule, { type Database } from "@sqlite.org/sqlite-wasm";

/** Open a database that lives in memory and is gone with its Worker. */
export async function openMemoryDatabase(): Promise<Database> {
  // SQLite installs these OPFS backends on startup and warns when the page has
  // no COOP/COEP headers. The app does not use them, so skip the attempt.
  Object.assign(globalThis, {
    sqlite3ApiConfig: {
      disable: { vfs: { opfs: true, "opfs-vfs": true, "opfs-wl": true } },
    },
  });
  const sqlite3 = await sqlite3InitModule();
  return new sqlite3.oo1.DB(":memory:");
}
