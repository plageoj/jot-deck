import type { DeckChoice } from "./deckSwitch";

/**
 * Keeps the URL and the browser history in step with the deck on screen
 * (docs/010-web-app.md). Not used in the desktop app.
 *
 * The browser moves to another entry before anyone can object. So the URL runs
 * ahead while an edit is being saved, and is taken back if that fails.
 */

const INDEX_KEY = "jotDeckIndex";

function readIndex(state: unknown): number | null {
  const index = (state as Record<string, unknown> | null)?.[INDEX_KEY];
  return typeof index === "number" ? index : null;
}

/** Read while this module loads: SvelteKit clears the state of the entry that
 * the page was opened on before it shows the page. */
const openedAt = readIndex(globalThis.history?.state) ?? 0;

/** The deck that a path of the app names, if any. */
export function deckIdInPath(path: string): string | null {
  return /^\/d\/([^/]+)\/?$/.exec(path)?.[1] ?? null;
}

export interface DeckHistoryOptions {
  /** The deck on screen, also while it is loading. */
  currentDeckId: () => string | null;
  hasDeck: (id: string) => boolean;
  openDeck: (id: string) => void;
  /** Going back or forward is a choice of a deck like any other. */
  chooseDeck: () => DeckChoice;
  /** An entry of the history asked for a deck that does not exist. */
  onMissingDeck: () => void;
}

export class DeckHistory {
  /** Position in the history of the entry for the deck on screen. */
  private index: number;
  private shownDeckId: string | null = null;
  private isReturning = false;

  constructor(
    private readonly options: DeckHistoryOptions,
    index = openedAt,
  ) {
    this.index = index;
  }

  start(): void {
    addEventListener("popstate", this.handlePopState);
  }

  stop(): void {
    removeEventListener("popstate", this.handlePopState);
  }

  get requestedDeckId(): string | null {
    return deckIdInPath(location.pathname);
  }

  /** To be called when another deck came on screen, whatever the reason. */
  follow(deckId: string | null): void {
    const requested = this.requestedDeckId;
    if (deckId === null) {
      // Null at first, too, while the decks are loading.
      if (this.shownDeckId !== null) this.write("replaceState", null);
    } else if (requested === deckId) {
      this.settle();
    } else if (requested !== null && this.options.hasDeck(requested)) {
      this.write("pushState", deckId);
    } else {
      this.write("replaceState", deckId);
    }
    this.shownDeckId = deckId;
  }

  private readonly handlePopState = async (): Promise<void> => {
    const isReturning = this.isReturning;
    this.isReturning = false;
    if (isReturning) {
      // Trying again could go back and forth without end.
      if (this.settleOnDeckToOpen() !== null) {
        this.write("replaceState", this.options.currentDeckId());
      }
      return;
    }

    // Staying is a choice, too: it takes the place of one still waiting.
    const choice = this.options.chooseDeck();
    if (this.settleOnDeckToOpen() === null) return;
    const mayOpen = await choice.mayOpen();
    if (!choice.isLast()) return;
    const deckId = this.settleOnDeckToOpen();
    if (deckId === null) return;
    if (mayOpen) this.options.openDeck(deckId);
    else this.returnToShownDeck();
  };

  /** To be called when the last choice did not open a deck: takes back the URL
   * if an earlier choice had moved it ahead. */
  restore(): void {
    const current = this.options.currentDeckId();
    if (current !== null && this.requestedDeckId !== current) this.returnToShownDeck();
  }

  /** The deck to open for the current entry. Null if the one on screen stays,
   * which the entry is for or, if it was for none that exists, is from now on. */
  private settleOnDeckToOpen(): string | null {
    const current = this.options.currentDeckId();
    // Still loading. The URL is read when the decks are there.
    if (current === null) return null;
    const requested = this.requestedDeckId;
    if (requested === current) {
      this.settle();
      return null;
    }
    if (requested !== null && this.options.hasDeck(requested)) return requested;
    this.write("replaceState", current);
    if (requested !== null) this.options.onMissingDeck();
    return null;
  }

  private returnToShownDeck(): void {
    const distance = this.index - (readIndex(history.state) ?? this.index);
    if (distance === 0) {
      this.write("replaceState", this.options.currentDeckId());
    } else {
      this.isReturning = true;
      history.go(distance);
    }
  }

  /** The current entry is the one for the deck on screen. */
  private settle(): void {
    const index = readIndex(history.state);
    if (index === null) this.write("replaceState", this.requestedDeckId);
    else this.index = index;
  }

  /** Make the current entry, or a new one after it, the one for the deck on screen. */
  private write(method: "pushState" | "replaceState", deckId: string | null): void {
    // The current entry can be another one than `index` tells while leaving.
    const index = readIndex(history.state) ?? this.index;
    this.index = method === "pushState" ? index + 1 : index;
    // A new entry removes those that a return still under way was heading for,
    // and then no event tells about it.
    if (method === "pushState") this.isReturning = false;
    // Keeps `?db=memory`, without which a reload would open the saved database.
    const url = (deckId === null ? "/" : `/d/${deckId}`) + location.search;
    // Keeping SvelteKit's part of the state makes its router see one and the same
    // page in all entries, and leave them alone. Called on the prototype because
    // SvelteKit replaces the methods in development to warn about such calls.
    History.prototype[method].call(
      history,
      { ...history.state, [INDEX_KEY]: this.index },
      "",
      url,
    );
  }
}
