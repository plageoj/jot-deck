import type { DatabaseStatus } from "./db-protocol";

/**
 * Connects the page with the browser database beyond plain operations: what
 * the user has to know about it, and what other tabs show about this one.
 * Loaded in the browser only.
 */
class WebDatabaseStatus {
  /** Null until the Worker reports it. */
  current = $state.raw<DatabaseStatus | null>(null);

  /** Set by the backend once it runs. */
  onDeckNameChange: ((name: string | null) => void) | null = null;
  private name: string | null = null;

  get deckName(): string | null {
    return this.name;
  }

  set deckName(name: string | null) {
    if (name === this.name) return;
    this.name = name;
    this.onDeckNameChange?.(name);
  }
}

export const webDatabaseStatus = new WebDatabaseStatus();
