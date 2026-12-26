/**
 * Database Module
 *
 * Provides a unified interface for database operations,
 * automatically selecting the appropriate backend:
 * - Tauri backend for desktop app
 * - Web backend (WASM SQLite in a Worker) for the browser
 */

import type { DatabaseBackend } from "./types";
export type { DatabaseBackend, CreateDeckParams, CreateColumnParams, CreateCardParams, DeckContents, DeckSeed } from "./types";

let backend: DatabaseBackend | null = null;
let initPromise: Promise<DatabaseBackend> | null = null;

/**
 * Check if running inside Tauri
 */
export function isTauri(): boolean {
  return globalThis.window !== undefined && "__TAURI_INTERNALS__" in globalThis;
}

/**
 * Get the database backend
 *
 * Automatically detects environment and returns the appropriate backend:
 * - TauriBackend when running in Tauri desktop app
 * - The web backend when running in a browser
 */
export async function getDatabase(): Promise<DatabaseBackend> {
  if (backend) return backend;
  if (initPromise !== null) return initPromise;

  initPromise = (async () => {
    if (isTauri()) {
      console.log("[db] Using Tauri backend");
      const { TauriBackend } = await import("./tauri-backend");
      backend = new TauriBackend();
    } else {
      console.log("[db] Using WASM SQLite backend");
      // Imported only here, so the desktop app never loads the Worker or the WASM.
      const { openWebBackend } = await import("./web-backend");
      backend = await openWebBackend();
    }
    return backend;
  })();

  return initPromise;
}

/**
 * Reset the database (for testing)
 */
export function resetDatabase(): void {
  backend = null;
  initPromise = null;
}
