import {
  ACTIVE_DECK_SETTING_KEY,
  TAG_PATTERN,
  type Deck,
  type Column,
  type Card,
  type Tag,
  type TrashItem,
  type ReporterConfig,
  type ActivityPage,
  type ChangeValue,
  type RestoreReport,
} from "#lib/types.ts";
import { getDatabase, type DatabaseBackend, type DeckContents } from "#lib/db/index.ts";
import { FocusManager } from "./focusManager.svelte";
import { StaleUndoError, UndoStack } from "./undoStack";
import { ReporterStreamController } from "./reporterStream";
import { ExternalChangeEvents } from "./externalChangeEvents";
import { CardEditSessions, type EditSession } from "./cardEditSessions";
import type { ColumnRenameChanges } from "./columnRename";
import { onboardingDeck } from "./onboardingDeck";

export { ACTIVE_DECK_SETTING_KEY };
export type { EditSession };

/** Something the user did to the board in this window. Writes by other
 * processes are not reported. */
export type BoardEvent =
  | { type: "cardCreated"; cardId: string }
  /** Saved with content; the editor may still be open. */
  | { type: "cardSaved"; cardId: string }
  | { type: "columnCreated"; columnId: string }
  /** Left the board, by themselves or with their column. An empty new card that
   * is dropped does not count. */
  | { type: "cardsDeleted"; cardIds: string[] }
  /** A card or a column, by undo or from the trash. The board shows it later. */
  | { type: "restored" };

const LAST_DECK_KEY = "jot-deck:last-deck-id";

const CARD_OCCUPIED_MESSAGE =
  "The card is being edited or streamed. Try again when that is finished.";
const CARD_DELETED_MESSAGE =
  "The card has already been deleted. This step was removed from the history.";

const COLUMN_DELETED_MESSAGE =
  "The column of this card has been deleted. This step was removed from the history.";

function errorText(error: unknown): string {
  return String((error as { message?: unknown } | null)?.message ?? error);
}

/** Everything the board shows for one deck, loaded off-state and committed at once. */
interface DeckSnapshot extends DeckContents {
  deckId: string;
}

function isBlank(content: string): boolean {
  return content.trim() === "";
}

export class DeckData {
  private db!: DatabaseBackend;
  /** Tail of the serialized active-deck writes (see `publishActiveDeck`). */
  private activeDeckWrite: Promise<void> = Promise.resolve();

  decks = $state<Deck[]>([]);
  currentDeck = $state<Deck | null>(null);
  columns = $state<Column[]>([]);
  cardsByColumn = $state<Record<string, Card[]>>({});
  loading = $state(true);
  /** Operation error shown as a dismissible banner over the board. */
  error = $state<string | null>(null);
  /** Set when the decks or the selected deck could not be loaded at all; the
   * board is replaced by a failure view with a retry until a load succeeds. */
  deckLoadError = $state<string | null>(null);
  /** Set when the database did not open, which leaves nothing to work with.
   * Only reloading the app tries again. */
  databaseError = $state<string | null>(null);
  deckTags = $state<Tag[]>([]);
  activeTagFilter = $state<string | null>(null);
  filteredCardIds = $state<Set<string> | null>(null);
  // Ephemeral streaming overlay (007-reporter-protocol.md): card_id →
  // in-progress text pushed by a Reporter's `card.stream.delta`. Kept separate
  // from `cardsByColumn` so DB-backed cards stay untouched — deltas never hit
  // SQLite. A card with an entry here renders the streamed text read-only and
  // shows an "AI generating" affordance until `card.stream.end` commits.
  streamingText = $state<Record<string, string>>({});
  /** Card id → content an external overwrite left on it, as of the last load. A
   * card is marked while it still shows that text, so an edit clears the mark
   * without a reload (008-mcp-server.md). */
  rewrittenContent = $state<Record<string, string>>({});
  // Set when a snapshot of currentDeck is committed. Use this — not
  // currentDeck — to drive logic that depends on the column list being ready.
  loadedDeckId = $state<string | null>(null);
  /** True on the very first launch: no deck exists and none was ever opened.
   * Deleting every deck later does not make it true again. */
  isFirstLaunch = false;
  /** Observer for the tutorial. */
  onBoardEvent: ((event: BoardEvent) => void) | null = null;
  // Bumped by every deck load; only the latest load may commit its snapshot.
  // Session-only control state — never persisted.
  private deckLoadGeneration = 0;
  /** The load under way, if any. */
  private deckLoad: Promise<boolean> | null = null;
  /** Counts what the user's own writes changed here without a load. A load that
   * began before such a change may lack it, so it starts over. */
  private localEdits = 0;
  /** Set by FocusManager, which has to keep focus on the same card. `change`
   * replaces columns or cards of the board; `isExternal` marks a change that
   * only brings in what happened outside this window. */
  aroundBoardChange: ((change: () => void, isExternal: boolean) => void) | null = null;
  /** The deck that the URL names, in the browser. Without one, the deck opened
   * last is shown first. */
  getRequestedDeckId: (() => string | null) | null = null;
  /** Called when an undo or redo brought a card or column back. */
  onRestored: ((type: "card" | "column", id: string) => void) | null = null;
  /** Cards and columns that this window deletes, until they are off the board. */
  private readonly removedHere = new Set<string>();
  // Generic Undo/Redo (001-keybindings.md). Session-scoped — cleared on
  // deck switch in `selectDeck`, never persisted.
  readonly history = new UndoStack();
  private readonly editSessions = new CardEditSessions({
    getBackend: () => this.db,
    onCardChanged: (card) => this.replaceCard(card),
    onRenewalError: (e) => {
      this.error = `Failed to renew card edit lock: ${e}`;
    },
  });
  // Cards created for immediate editing that have not yet been saved with
  // content, mapped to the history generation captured at creation. Their
  // create is recorded on the first non-empty save; dismissed while still
  // empty, they are physically deleted instead (no trash, no undo entry).
  private readonly newCardGenerations = new Map<string, number>();

  async init() {
    try {
      this.db = await getDatabase();
    } catch (e) {
      this.databaseError = e instanceof Error ? e.message : String(e);
      this.loading = false;
      return;
    }
    await this.loadDecks();
  }

  async loadDecks() {
    try {
      this.loading = true;
      this.deckLoadError = null;
      this.decks = await this.db.getAllDecks();
      if (this.decks.length === 0) {
        // Read first: another tab may open the deck as soon as it exists.
        const neverOpened = this.getLastDeckId() === null;
        const first = this.db.ensureFirstDeck
          ? await this.db.ensureFirstDeck(onboardingDeck())
          : { decks: [await this.createOnboardingDeck()], created: true };
        this.decks = first.decks;
        this.isFirstLaunch = neverOpened && first.created;
      }
      if (this.decks.length > 0) {
        const requestedId = this.getRequestedDeckId?.() ?? null;
        const deckId = requestedId ?? this.getLastDeckId();
        const deck = this.decks.find((d) => d.id === deckId);
        await this.selectDeck(deck ?? this.decks[0]);
        if (requestedId && !deck) await this.reportMissingDeck();
      }
    } catch (e) {
      this.deckLoadError = `Failed to load decks: ${e}`;
    } finally {
      this.loading = false;
    }
  }

  /**
   * Build the "Getting Started" onboarding deck (columns + seed cards) and
   * return it. The caller owns `this.decks` — this only creates persisted
   * records so it can be reused both on first launch and by an on-demand
   * "Restore Getting Started deck" command.
   */
  private async createOnboardingDeck(): Promise<Deck> {
    const seed = onboardingDeck();
    const deck = await this.db.createDeck({ name: seed.name });
    for (const { name, cards } of seed.columns) {
      const column = await this.db.createColumn({ deck_id: deck.id, name });
      for (const content of cards) {
        await this.db.createCard({ column_id: column.id, content });
      }
    }
    return deck;
  }

  /**
   * Recreate the "Getting Started" onboarding deck on demand (via the command
   * palette). Non-destructive: the fresh deck is prepended to the list and
   * selected, leaving existing decks untouched. This is the only way back to
   * the onboarding content after first launch, since the delete-deck UI is
   * hidden when a single deck remains. For `mayOpen` see `createDeck`.
   */
  async restoreOnboardingDeck(mayOpen?: () => Promise<boolean>): Promise<Deck | null> {
    try {
      const deck = await this.createOnboardingDeck();
      this.addDeck(deck);
      if (mayOpen && !(await mayOpen())) return deck;
      await this.selectDeck(deck);
      return deck;
    } catch (e) {
      this.error = `Failed to restore onboarding deck: ${e}`;
      return null;
    }
  }

  /** An external change may have put it in the list already. */
  private addDeck(deck: Deck) {
    this.localEdits++;
    this.decks = [deck, ...this.decks.filter(({ id }) => id !== deck.id)];
  }

  private getLastDeckId(): string | null {
    try {
      return localStorage.getItem(LAST_DECK_KEY);
    } catch {
      return null;
    }
  }

  private saveLastDeckId(id: string) {
    try {
      localStorage.setItem(LAST_DECK_KEY, id);
    } catch {
      // localStorage unavailable — ignore
    }
    this.publishActiveDeck(id);
  }

  /** Record the active deck in the shared DB so external processes (the MCP
   * bridge) can report it. Writes are chained FIFO so rapid switches land in
   * order (the last switch wins). Best-effort: a failure never blocks a switch
   * or later writes. */
  private publishActiveDeck(id: string) {
    this.activeDeckWrite = this.activeDeckWrite.then(() =>
      this.db
        .setSettings(ACTIVE_DECK_SETTING_KEY, JSON.stringify(id))
        .catch((e) => console.warn("Failed to record active deck:", e)),
    );
  }

  /** Switch to `deck`. The previous deck's board is cleared immediately so it
   * can never be shown or mutated under the new deck's name. */
  async selectDeck(deck: Deck): Promise<boolean> {
    this.currentDeck = deck;
    this.loadedDeckId = null;
    this.deckLoadError = null;
    this.columns = [];
    this.cardsByColumn = {};
    this.rewrittenContent = {};
    this.deckTags = [];
    this.history.clear();
    this.newCardGenerations.clear();
    this.saveLastDeckId(deck.id);
    this.clearTagFilter();
    return this.refreshDeck();
  }

  /** Tell that the deck of a URL does not exist, and another one is shown. */
  async reportMissingDeck(): Promise<void> {
    // A database in memory has new decks after each reload, so it is normal there.
    if (this.isTemporary) return;
    // A load that completes clears the messages about the previous deck.
    while (this.deckLoad) await this.deckLoad;
    if (!this.currentDeck || !this.isDeckLoaded) return;
    this.error = `The deck at this address was not found. Now showing "${this.currentDeck.name}".`;
  }

  /** Whether everything is gone after a reload anyway. */
  get isTemporary(): boolean {
    return this.db?.isTemporary?.() ?? false;
  }

  /** Whether the board shows a committed snapshot of the selected deck. Data
   * mutations are only meaningful in this state. */
  get isDeckLoaded(): boolean {
    return (
      this.currentDeck !== null && this.loadedDeckId === this.currentDeck.id
    );
  }

  private changeBoard(change: () => void, isExternal = false) {
    const cardsBefore = this.cardsByColumn;
    if (this.aroundBoardChange) this.aroundBoardChange(change, isExternal);
    else change();
    const onBoard = new Set([
      ...this.columns.map(({ id }) => id),
      ...Object.values(this.cardsByColumn).flatMap((cards) => cards.map(({ id }) => id)),
    ]);
    if (this.onBoardEvent) {
      const cardIds = Object.entries(cardsBefore).flatMap(([columnId, cards]) =>
        cards
          .filter(({ id, content }) => !onBoard.has(id) && !isBlank(content))
          .filter(({ id }) => this.removedHere.has(id) || this.removedHere.has(columnId))
          .map(({ id }) => id),
      );
      if (cardIds.length > 0) this.onBoardEvent({ type: "cardsDeleted", cardIds });
    }
    for (const id of this.removedHere) if (!onBoard.has(id)) this.removedHere.delete(id);
  }

  /** Whether a card or column that just left the board was deleted by this window. */
  wasRemovedHere(id: string): boolean {
    return this.removedHere.has(id);
  }

  /** Run a deletion of `id`. It is noted beforehand, because an external change
   * can bring the deletion to the board before its answer arrives. */
  private async remove<T>(id: string, run: () => Promise<T>): Promise<T> {
    this.removedHere.add(id);
    try {
      return await run();
    } catch (e) {
      this.removedHere.delete(id);
      throw e;
    }
  }

  /**
   * The single load/commit path for the selected deck (deck switch, external
   * change, and every post-mutation refresh). Loads a complete snapshot without
   * touching reactive state, then commits it only if no newer load started and
   * the deck is still selected. Any failed fetch fails the whole snapshot, so
   * a partial result never replaces cards with empty columns: a loaded board is
   * kept as-is (error banner), and an unloaded deck shows the failure view.
   * `mayCommit` is given for an external change and can still refuse it.
   */
  refreshDeck(mayCommit?: () => boolean): Promise<boolean> {
    const load = this.loadDeck(mayCommit).finally(() => {
      if (this.deckLoad === load) this.deckLoad = null;
    });
    this.deckLoad = load;
    return load;
  }

  private async loadDeck(mayCommit?: () => boolean): Promise<boolean> {
    const deckId = this.currentDeck?.id;
    if (!deckId) return false;
    const generation = ++this.deckLoadGeneration;
    const isCurrent = () =>
      generation === this.deckLoadGeneration &&
      this.currentDeck?.id === deckId;
    try {
      for (;;) {
        const { localEdits } = this;
        const snapshot = await this.loadSnapshot(deckId);
        if (!isCurrent()) return false;
        if (localEdits !== this.localEdits) continue;
        if (mayCommit && !mayCommit()) return false;
        this.changeBoard(() => this.commitSnapshot(snapshot), mayCommit !== undefined);
        return true;
      }
    } catch (e) {
      if (!isCurrent()) {
        console.error(`Discarded failed load for deck ${deckId}:`, e);
      } else if (this.loadedDeckId === deckId) {
        this.error = `Failed to reload deck: ${e}`;
      } else {
        this.deckLoadError = `Failed to load deck: ${e}`;
      }
      return false;
    }
  }

  /**
   * Show what was changed outside this window: the deck list, and the deck on
   * screen or, if that was deleted, another one. `mayCommit` is asked right
   * before anything changes on screen. False when the change is not on screen.
   */
  async applyExternalChange(mayCommit: () => boolean): Promise<boolean> {
    // Superseding a load that one of the user's own actions waits for would make
    // the action continue on the board from before it.
    while (this.deckLoad) await this.deckLoad;
    let decks: Deck[];
    try {
      let localEdits: number;
      do {
        ({ localEdits } = this);
        decks = await this.db.getAllDecks();
      } while (localEdits !== this.localEdits);
    } catch (e) {
      this.error = `Failed to reload decks: ${e}`;
      return false;
    }
    if (!mayCommit()) return false;

    this.decks = decks;
    const previous = this.currentDeck;
    const current = decks.find((deck) => deck.id === previous?.id);
    if (current) {
      this.currentDeck = current;
      while (this.deckLoad) await this.deckLoad;
      return this.refreshDeck(mayCommit);
    }
    if (previous) FocusManager.clearStateFor(previous.id);
    await this.leaveDeletedDeck();
    // After the switch, which clears the messages about the previous deck.
    if (previous) {
      this.error =
        `The deck "${previous.name}" was deleted outside this window.` +
        (this.currentDeck ? ` Now showing "${this.currentDeck.name}".` : "");
    }
    return this.currentDeck === null || this.isDeckLoaded;
  }

  /** The deck on screen is gone from `decks`: show another one, if any. */
  private async leaveDeletedDeck(): Promise<void> {
    if (this.decks.length > 0) {
      await this.selectDeck(this.decks[0]);
      return;
    }
    this.currentDeck = null;
    this.loadedDeckId = null;
    this.deckLoadError = null;
    this.columns = [];
    this.cardsByColumn = {};
    this.deckTags = [];
  }

  /** User-initiated reload (Reload Deck command / failure-view retry). Falls
   * back to reloading the deck list when not even that could be loaded. */
  async reloadDeck(): Promise<boolean> {
    if (!this.currentDeck) {
      await this.loadDecks();
      return this.isDeckLoaded;
    }
    return this.refreshDeck();
  }

  private async loadSnapshot(deckId: string): Promise<DeckSnapshot> {
    return { deckId, ...(await this.db.getDeckSnapshot(deckId)) };
  }

  private commitSnapshot(snapshot: DeckSnapshot) {
    // The first commit for a deck (switch or retry) starts a fresh board, so
    // stale banners from the previous one go away with it.
    if (this.loadedDeckId !== snapshot.deckId) this.error = null;
    this.columns = snapshot.columns;
    this.cardsByColumn = snapshot.cardsByColumn;
    this.deckTags = snapshot.tags;
    const rewritten = new Set(snapshot.rewrittenCardIds);
    this.rewrittenContent = Object.fromEntries(
      Object.values(snapshot.cardsByColumn)
        .flat()
        .filter((card) => rewritten.has(card.id))
        .map((card) => [card.id, card.content]),
    );
    this.loadedDeckId = snapshot.deckId;
    this.deckLoadError = null;
    if (this.activeTagFilter) this.filterByTag(this.activeTagFilter);
  }

  /**
   * Refresh only what depends on tags (the active tag filter and the deck's
   * tag list) after an in-place card content patch. Saves
   * happen mid-edit, where a full board reload is deliberately deferred (see
   * the external-change effect in +page.svelte). Commits only if no deck load
   * started meanwhile — such a load carries fresher tags itself.
   */
  private async refreshDeckTags(): Promise<void> {
    if (this.activeTagFilter) this.filterByTag(this.activeTagFilter);
    const deckId = this.currentDeck?.id;
    if (!deckId) return;
    const generation = this.deckLoadGeneration;
    try {
      const tags = await this.db.getTagsByDeck(deckId);
      if (
        generation === this.deckLoadGeneration &&
        this.currentDeck?.id === deckId
      ) {
        this.deckTags = tags;
      }
    } catch (e) {
      console.error("Failed to load deck tags:", e);
    }
  }

  // --- External change observation (008-mcp-server.md, 010-web-app.md) ---
  // On the desktop, the Rust side polls `PRAGMA data_version` (~1s) and emits
  // `external-db-change` when another process (CLI / MCP bridge) commits to the
  // shared DB. In the browser, the backend reports the commits of other tabs.
  // Each debounced observation bumps `externalChangeTick`; a single $effect in
  // the page reacts to that tick (and to what the user is doing) and calls
  // `applyExternalChange` when it's safe — one reactive source of truth, so
  // deferring during an edit and resuming after it need no separate flush path.

  /** Bumped (debounced) each time an external DB change is observed. Read from a
   * reactive $effect that decides when to actually reload. */
  externalChangeTick = $state(0);
  private readonly externalEvents = new ExternalChangeEvents({
    watchBackend: (listener) => this.db.watchChanges?.(listener),
    onExternalChange: () => {
      this.externalChangeTick++;
    },
    onReporterStream: (event) => this.reporterStreams.handle(event),
  });
  private readonly reporterStreams = new ReporterStreamController({
    getStreamingText: () => this.streamingText,
    setStreamingText: (value) => {
      this.streamingText = value;
    },
    reloadColumn: async (columnId) => {
      // A column outside the loaded board (another deck, or one created after
      // the last load) is picked up by the debounced full reconcile instead.
      if (!this.cardsByColumn[columnId]) {
        this.externalEvents.requestExternalChange();
        return;
      }
      await this.refreshDeck();
    },
    scheduleReload: () => this.externalEvents.requestExternalChange(),
  });

  /** Subscribe to changes made by other processes or browser tabs. */
  async watchExternalChanges(): Promise<void> {
    if (this.databaseError !== null) return;
    await this.externalEvents.start();
  }

  /** Whether a card is currently receiving a Reporter stream (read-only). */
  isStreaming(cardId: string): boolean {
    return this.streamingText[cardId] !== undefined;
  }

  stopWatchingExternalChanges() {
    this.externalEvents.stop();
    // After the listeners are gone no `end` event can arrive, so any open stream
    // overlay would be permanently stale. Cancel pending timers and drop all
    // overlay state (deltas + streaming text) so nothing stays stuck read-only.
    this.reporterStreams.stop();
  }

  /** `mayOpen` is asked once the deck exists, which can take long. Without its
   * consent, the deck on screen stays. */
  async createDeck(mayOpen?: () => Promise<boolean>): Promise<Deck | null> {
    try {
      const deck = await this.db.createDeck({ name: "New Deck" });
      this.addDeck(deck);
      if (mayOpen && !(await mayOpen())) return deck;
      await this.selectDeck(deck);
      return deck;
    } catch (e) {
      this.error = `Failed to create deck: ${e}`;
      return null;
    }
  }

  async renameDeck(id: string, name: string): Promise<Deck | null> {
    try {
      const updated = await this.db.updateDeck(id, name);
      this.localEdits++;
      this.decks = this.decks.map((d) => (d.id === id ? updated : d));
      if (this.currentDeck?.id === id) {
        this.currentDeck = updated;
      }
      return updated;
    } catch (e) {
      this.error = `Failed to rename deck: ${e}`;
      return null;
    }
  }

  async deleteDeck(id: string): Promise<boolean> {
    try {
      await this.db.deleteDeck(id);
      this.localEdits++;
      FocusManager.clearStateFor(id);
      this.decks = this.decks.filter((d) => d.id !== id);
      if (this.currentDeck?.id === id) await this.leaveDeletedDeck();
      return true;
    } catch (e) {
      this.error = `Failed to delete deck: ${e}`;
      return false;
    }
  }

  /** Build a paste-ready mcpServers config snippet, optionally limiting writes
   * to `writeColumnIds`.
   * Returns null when unavailable (browser backend). */
  async generateMcpConfig(writeColumnIds?: string[]): Promise<string | null> {
    try {
      return await this.db.generateMcpConfig(writeColumnIds);
    } catch (e) {
      this.error = `Failed to generate MCP config: ${e}`;
      return null;
    }
  }

  // ============================================
  // Reporter host (007-reporter-protocol.md)
  // ============================================
  // Thin pass-throughs to the backend. Unlike most DeckData methods these
  // re-throw instead of funnelling into `this.error`, so the registration
  // dialog can surface failures inline per Reporter row rather than as a
  // board-wide error banner.

  listReporters(): Promise<ReporterConfig[]> {
    return this.db.listReporters();
  }

  /** Any deck's columns, for a Reporter's column allowlist (it may span decks). */
  listDeckColumns(deckId: string): Promise<Column[]> {
    return this.db.getColumnsByDeck(deckId);
  }

  addReporter(config: ReporterConfig): Promise<ReporterConfig> {
    return this.db.addReporter(config);
  }

  updateReporter(config: ReporterConfig): Promise<ReporterConfig> {
    return this.db.updateReporter(config);
  }

  removeReporter(reporterId: string): Promise<void> {
    return this.db.removeReporter(reporterId);
  }

  startReporter(reporterId: string): Promise<void> {
    return this.db.startReporter(reporterId);
  }

  stopReporter(reporterId: string): Promise<void> {
    return this.db.stopReporter(reporterId);
  }

  listRunningReporters(): Promise<string[]> {
    return this.db.listRunningReporters();
  }

  // ============================================
  // Activity (008-mcp-server.md)
  // ============================================
  // Like the Reporter operations, these reject instead of setting
  // `this.error`, so the palette can show failures itself.

  /** A restore, or its undo / redo, is running. Large ones take seconds, during
   * which the board takes no input: it would act on a board about to change,
   * and most commands would wait for the database on the main thread. */
  restoring = $state(false);

  private async whileRestoring<T>(task: () => Promise<T>): Promise<T> {
    if (this.restoring) throw new Error("Another restore is still running.");
    this.restoring = true;
    try {
      return await task();
    } finally {
      this.restoring = false;
    }
  }

  /** The newest external writes to the current deck, or to one card. */
  async listActivity(cardId: string | null, limit: number): Promise<ActivityPage> {
    if (!this.currentDeck) return { changes: [], labels: {}, has_more: false };
    return this.db.listActivity(this.currentDeck.id, cardId, limit);
  }

  /** Restore external writes as one undoable operation. `confirmed` is the
   * current value the user agreed to replace, for a change edited since. */
  restoreChanges(changeIds: string[], confirmed?: ChangeValue): Promise<RestoreReport> {
    return this.whileRestoring(() => this.restoreChangesImpl(changeIds, confirmed));
  }

  private async restoreChangesImpl(
    changeIds: string[],
    confirmed?: ChangeValue,
  ): Promise<RestoreReport> {
    const generation = this.history.currentGeneration;
    const report = await this.db.restoreChanges(changeIds, confirmed);
    if (report.undo.length > 0) {
      // Undo and redo are the same operation: applying the steps yields the
      // ones that revert it.
      let steps = report.undo;
      const applySteps = async () => {
        const result = await this.db.applyRestoreSteps(steps);
        if (result.status === "locked") throw new Error(CARD_OCCUPIED_MESSAGE);
        await this.refreshDeck();
        if (result.inverse.length === 0) {
          throw new StaleUndoError(
            "The restored items were changed or deleted since. They were kept as they are and this step was removed from the history.",
          );
        }
        steps = result.inverse;
        if (result.skipped > 0) {
          this.error = `${result.skipped} of the restored changes were left as they are because the items were changed or deleted since.`;
        }
      };
      const toggle = () => this.whileRestoring(applySteps);
      this.history.push({ undo: toggle, redo: toggle }, generation);
      await this.refreshDeck();
    }
    return report;
  }

  /** Text of a card or name of a column on the board. */
  boardLabel(id: string): string | null {
    return this.columns.find((c) => c.id === id)?.name ?? this.findCardContent(id);
  }

  /** `restore` marks an undo / redo: it writes back values the column had
   * before, so a description over the length limit can be restored too. */
  private async editColumnImpl(
    id: string,
    changes: ColumnRenameChanges,
    restore = false,
  ): Promise<Column> {
    const updated = await this.db.updateColumn(
      id,
      changes.name,
      changes.description,
      undefined,
      restore,
    );
    this.localEdits++;
    this.columns = this.columns.map((c) => (c.id === id ? updated : c));
    return updated;
  }

  /** Updates a column's name and/or description (an empty description clears
   * it) as one undoable step. */
  async editColumn(
    id: string,
    changes: ColumnRenameChanges,
    record = true,
  ): Promise<Column | null> {
    const previous = this.columns.find((c) => c.id === id);
    const generation = this.history.currentGeneration;
    try {
      const updated = await this.editColumnImpl(id, changes);
      if (record && previous) {
        const before: ColumnRenameChanges = {};
        if (changes.name !== undefined && changes.name !== previous.name) {
          before.name = previous.name;
        }
        if (
          changes.description !== undefined &&
          changes.description !== (previous.description ?? "")
        ) {
          before.description = previous.description ?? "";
        }
        if (Object.keys(before).length > 0) {
          const after: ColumnRenameChanges = {};
          if (before.name !== undefined) after.name = changes.name;
          if (before.description !== undefined) after.description = changes.description;
          this.history.push(
            {
              undo: async () => {
                await this.editColumnImpl(id, before, true);
              },
              redo: async () => {
                await this.editColumnImpl(id, after, true);
              },
            },
            generation,
          );
        }
      }
      return updated;
    } catch (e) {
      this.error = `Failed to update column: ${e}`;
      return null;
    }
  }

  async renameColumn(id: string, name: string, record = true): Promise<Column | null> {
    return this.editColumn(id, { name }, record);
  }

  async createColumn(record = true): Promise<Column | null> {
    if (!this.currentDeck) return null;
    const generation = this.history.currentGeneration;
    try {
      const col = await this.db.createColumn({ deck_id: this.currentDeck.id });
      this.localEdits++;
      // An external change may have brought it in already.
      if (!this.columns.some(({ id }) => id === col.id)) {
        this.columns = [...this.columns, col];
        this.cardsByColumn[col.id] = [];
      }
      if (record) this.recordColumnCreate(col.id, generation);
      this.onBoardEvent?.({ type: "columnCreated", columnId: col.id });
      return col;
    } catch (e) {
      this.error = `Failed to create column: ${e}`;
      return null;
    }
  }

  async createColumnAtPosition(
    position: number,
    record = true,
  ): Promise<Column | null> {
    if (!this.currentDeck) return null;
    const generation = this.history.currentGeneration;
    try {
      const col = await this.db.createColumn({
        deck_id: this.currentDeck.id,
        position,
      });
      // The column exists even if this refresh fails or is superseded, so it is
      // still recorded; the board catches up on the next successful load.
      await this.refreshDeck();
      if (record) this.recordColumnCreate(col.id, generation);
      this.onBoardEvent?.({ type: "columnCreated", columnId: col.id });
      return col;
    } catch (e) {
      this.error = `Failed to create column: ${e}`;
      return null;
    }
  }

  async createCard(
    columnId: string,
    content = "",
    position?: number,
    record = true,
  ): Promise<Card | null> {
    const generation = this.history.currentGeneration;
    try {
      const card = await this.db.createCard({
        column_id: columnId,
        content,
        position,
      });
      if (position === undefined) {
        this.localEdits++;
        // An external change may have brought it in already.
        const cards = this.cardsByColumn[columnId] ?? [];
        if (!cards.some(({ id }) => id === card.id)) {
          this.cardsByColumn[columnId] = [...cards, card];
        }
      } else {
        await this.refreshDeck();
      }
      if (record) this.recordCardCreate(card.id, generation);
      return card;
    } catch (e) {
      this.error = `Failed to create card: ${e}`;
      return null;
    }
  }

  /** Create an empty card for immediate editing. Nothing is recorded until it
   * is saved with content; dismissing it empty discards it (see
   * `finishCardEdit`). */
  async createNewCard(columnId: string, position?: number): Promise<Card | null> {
    const generation = this.history.currentGeneration;
    const card = await this.createCard(columnId, "", position, false);
    if (card) {
      this.newCardGenerations.set(card.id, generation);
      this.onBoardEvent?.({ type: "cardCreated", cardId: card.id });
    }
    return card;
  }

  /** Undo/redo effect of a GUI edit: swaps `from` for `to`, and rejects rather
   * than overwrite a card that is occupied or was changed by someone else. */
  private async revertCardContent(
    cardId: string,
    from: string,
    to: string,
  ): Promise<void> {
    const { status, card } = await this.db.replaceCardContent(cardId, from, to);
    if (status === "locked") throw new Error(CARD_OCCUPIED_MESSAGE);
    if (status === "deleted") {
      await this.refreshDeck();
      throw new StaleUndoError(CARD_DELETED_MESSAGE);
    }
    this.replaceCard(card);
    await this.refreshDeckTags();
    if (status === "changed") {
      throw new StaleUndoError(
        "The card was changed by someone else after this edit. Its current content was kept and this step was removed from the history.",
      );
    }
  }

  /** Acquire the repository lock before mounting the GUI editor. */
  async startCardEdit(cardId: string): Promise<EditSession | null> {
    try {
      return await this.editSessions.start(cardId);
    } catch (e) {
      this.error = `Failed to edit card: ${e}`;
      this.keepNewCard(cardId);
      return null;
    }
  }

  /** A new card whose editor never opened cannot be discarded (that needs its
   * edit lock), so keep it as an ordinary card whose create can be undone. */
  keepNewCard(cardId: string): void {
    const generation = this.newCardGenerations.get(cardId);
    if (generation === undefined) return;
    this.newCardGenerations.delete(cardId);
    this.recordCardCreate(cardId, generation);
  }

  /** Commit a GUI edit using its owner and version. `release` is :wq/Ctrl+Enter. */
  async saveCardEdit(
    session: EditSession,
    content: string,
    release = false,
    record = true,
  ): Promise<boolean> {
    const generation = this.history.currentGeneration;
    // Overlaps when saving is slow, e.g. :w and then Ctrl+Enter. Everything read
    // below depends on what the earlier save leaves.
    while (this.editSessions.pendingSave(session)) {
      await this.editSessions.pendingSave(session);
    }
    if (!this.editSessions.isActive(session)) {
      this.error = "Cannot save card: edit lock is not held";
      return false;
    }
    const newCardGeneration = this.newCardGenerations.get(session.cardId);
    if (newCardGeneration !== undefined && release && isBlank(content)) {
      return this.discardNewCard(session);
    }
    const previousContent = this.findCardContent(session.cardId);
    try {
      await this.editSessions.save(session, content, release);
      if (newCardGeneration !== undefined) {
        // The first non-empty save is what creates the card, as far as undo
        // is concerned; its earlier empty state is never a step to return to.
        if (!isBlank(content)) {
          this.newCardGenerations.delete(session.cardId);
          if (record) this.recordCardCreate(session.cardId, newCardGeneration);
        }
      } else if (record && previousContent !== null && previousContent !== content) {
        this.history.push(
          {
            undo: () => this.revertCardContent(session.cardId, content, previousContent),
            redo: () => this.revertCardContent(session.cardId, previousContent, content),
          },
          generation,
        );
      }
      if (!isBlank(content)) {
        this.onBoardEvent?.({ type: "cardSaved", cardId: session.cardId });
      }
      await this.refreshDeckTags();
      return true;
    } catch (e) {
      this.error = (await this.isCardDeleted(session.cardId))
        ? "The card was deleted while you were editing it. Copy your text before you discard the edit."
        : `Failed to save card: ${e}`;
      return false;
    }
  }

  /** Whether the card is in the trash, or gone together with its deck. */
  private async isCardDeleted(cardId: string): Promise<boolean> {
    try {
      return (await this.db.getCard(cardId)).deleted_at !== null;
    } catch (e) {
      return errorText(e).includes("Card not found");
    }
  }

  async cancelCardEdit(session: EditSession): Promise<boolean> {
    return this.finishCardEdit(session);
  }

  async finishCardEdit(session: EditSession): Promise<boolean> {
    // It also decides whether a new card is still empty.
    while (this.editSessions.pendingSave(session)) {
      await this.editSessions.pendingSave(session);
    }
    if (
      this.newCardGenerations.has(session.cardId) &&
      isBlank(this.findCardContent(session.cardId) ?? "")
    ) {
      return this.discardNewCard(session);
    }
    try {
      await this.editSessions.release(session);
      return true;
    } catch (e) {
      if (await this.isCardDeleted(session.cardId)) {
        this.editSessions.abandon(session);
        return true;
      }
      this.error = `Failed to release card edit: ${e}`;
      // The session is kept so the UI can retry without abandoning the lock owner.
      return false;
    }
  }

  private async discardNewCard(session: EditSession): Promise<boolean> {
    try {
      await this.editSessions.discard(session);
    } catch (e) {
      if (!(await this.isCardDeleted(session.cardId))) {
        this.error = `Failed to discard empty card: ${e}`;
        // The session is kept so the UI can retry without abandoning the lock owner.
        return false;
      }
      this.editSessions.abandon(session);
    }
    this.newCardGenerations.delete(session.cardId);
    // Drop it locally first: a failed reload keeps the previous snapshot.
    this.localEdits++;
    this.removedHere.add(session.cardId);
    this.changeBoard(() => {
      for (const [columnId, cards] of Object.entries(this.cardsByColumn)) {
        if (cards.some((c) => c.id === session.cardId)) {
          this.cardsByColumn[columnId] = cards.filter((c) => c.id !== session.cardId);
        }
      }
    });
    await this.refreshDeck();
    return true;
  }

  private replaceCard(updatedCard: Card) {
    this.localEdits++;
    for (const columnId of Object.keys(this.cardsByColumn)) {
      const cards = this.cardsByColumn[columnId];
      const index = cards.findIndex((c) => c.id === updatedCard.id);
      if (index !== -1) {
        this.cardsByColumn[columnId] = [
          ...cards.slice(0, index),
          updatedCard,
          ...cards.slice(index + 1),
        ];
        return;
      }
    }
  }

  findCardContent(cardId: string): string | null {
    for (const cards of Object.values(this.cardsByColumn)) {
      const card = cards.find((c) => c.id === cardId);
      if (card) return card.content;
    }
    return null;
  }

  private findColumnIdForCard(cardId: string): string | null {
    for (const [columnId, cards] of Object.entries(this.cardsByColumn)) {
      if (cards.some((c) => c.id === cardId)) return columnId;
    }
    return null;
  }

  private recordColumnCreate(id: string, generation: number): void {
    this.history.push(
      {
        undo: () => this.deleteColumnImpl(id),
        redo: () => this.bringBack("column", id),
      },
      generation,
    );
  }

  private recordColumnDelete(id: string, generation: number): void {
    this.history.push(
      {
        undo: () => this.bringBack("column", id),
        redo: () => this.deleteColumnImpl(id),
      },
      generation,
    );
  }

  private recordCardCreate(id: string, generation: number): void {
    this.history.push(
      {
        undo: () => this.deleteUnoccupiedCard(id),
        redo: () => this.bringBack("card", id),
      },
      generation,
    );
  }

  private recordCardDelete(id: string, generation: number): void {
    this.history.push(
      {
        undo: () => this.bringBack("card", id),
        redo: () => this.deleteUnoccupiedCard(id),
      },
      generation,
    );
  }

  /** Run an undo / redo effect that puts a card into a column. That may have been
   * deleted elsewhere, and keeping the step would block the ones before it. */
  private async intoColumn(effect: () => Promise<void>): Promise<void> {
    try {
      await effect();
    } catch (e) {
      if (!errorText(e).includes("Column is deleted")) throw e;
      await this.refreshDeck();
      throw new StaleUndoError(COLUMN_DELETED_MESSAGE);
    }
  }

  private async bringBack(type: "card" | "column", id: string): Promise<void> {
    await this.intoColumn(() => this.restoreDeleted(type, id));
    this.onRestored?.(type, id);
  }

  private async deleteColumnImpl(columnId: string): Promise<void> {
    await this.remove(columnId, () => this.db.deleteColumn(columnId));
    await this.refreshDeck();
  }

  async deleteColumn(columnId: string, record = true): Promise<boolean> {
    const generation = this.history.currentGeneration;
    try {
      await this.deleteColumnImpl(columnId);
      if (record) this.recordColumnDelete(columnId, generation);
      return true;
    } catch (e) {
      this.error = `Failed to delete column: ${e}`;
      return false;
    }
  }

  private async deleteCardImpl(cardId: string): Promise<void> {
    await this.remove(cardId, () => this.db.deleteCard(cardId));
    await this.refreshDeck();
  }

  /** Undo/redo effect that deletes a card: rejects while it is being edited or
   * streamed, since deleting it would lose the unfinished text. */
  private async deleteUnoccupiedCard(cardId: string): Promise<void> {
    const result = await this.remove(cardId, () => this.db.deleteCardUnlessLocked(cardId));
    if (result !== "deleted") this.removedHere.delete(cardId);
    if (result === "locked") throw new Error(CARD_OCCUPIED_MESSAGE);
    await this.refreshDeck();
    if (result === "already_deleted") throw new StaleUndoError(CARD_DELETED_MESSAGE);
  }

  async deleteCard(cardId: string, record = true): Promise<boolean> {
    const generation = this.history.currentGeneration;
    try {
      await this.deleteCardImpl(cardId);
      if (record) this.recordCardDelete(cardId, generation);
      return true;
    } catch (e) {
      this.error = `Failed to delete card: ${e}`;
      return false;
    }
  }

  private async moveColumnImpl(id: string, position: number): Promise<void> {
    await this.db.moveColumn(id, position);
    await this.refreshDeck();
  }

  async moveColumn(id: string, position: number, record = true): Promise<boolean> {
    const fromPosition = this.columns.findIndex((c) => c.id === id);
    const generation = this.history.currentGeneration;
    try {
      await this.moveColumnImpl(id, position);
      if (record && fromPosition !== -1 && fromPosition !== position) {
        this.history.push(
          {
            undo: () => this.moveColumnImpl(id, fromPosition),
            redo: () => this.moveColumnImpl(id, position),
          },
          generation,
        );
      }
      return true;
    } catch (e) {
      this.error = `Failed to move column: ${e}`;
      return false;
    }
  }

  private async moveCardImpl(id: string, position: number): Promise<void> {
    await this.db.moveCard(id, position);
    await this.refreshDeck();
  }

  async moveCard(id: string, position: number, record = true): Promise<boolean> {
    const columnId = this.findColumnIdForCard(id);
    const fromPosition = columnId
      ? (this.cardsByColumn[columnId] ?? []).findIndex((c) => c.id === id)
      : -1;
    const generation = this.history.currentGeneration;
    try {
      await this.moveCardImpl(id, position);
      if (record && fromPosition !== -1 && fromPosition !== position) {
        this.history.push(
          {
            undo: () => this.moveCardImpl(id, fromPosition),
            redo: () => this.moveCardImpl(id, position),
          },
          generation,
        );
      }
      return true;
    } catch (e) {
      this.error = `Failed to move card: ${e}`;
      return false;
    }
  }

  private async moveCardToColumnImpl(
    cardId: string,
    columnId: string,
  ): Promise<void> {
    await this.db.moveCardToColumn(cardId, columnId);
    await this.refreshDeck();
  }

  async moveCardToColumn(
    cardId: string,
    columnId: string,
    record = true,
  ): Promise<boolean> {
    const fromColumnId = this.findColumnIdForCard(cardId);
    const fromPosition = fromColumnId
      ? (this.cardsByColumn[fromColumnId] ?? []).findIndex(
          (c) => c.id === cardId,
        )
      : -1;
    const generation = this.history.currentGeneration;
    try {
      await this.moveCardToColumnImpl(cardId, columnId);
      if (record && fromColumnId && fromColumnId !== columnId) {
        this.history.push(
          {
            undo: async () => {
              await this.intoColumn(() => this.moveCardToColumnImpl(cardId, fromColumnId));
              if (fromPosition !== -1) {
                await this.moveCardImpl(cardId, fromPosition);
              }
            },
            redo: () => this.intoColumn(() => this.moveCardToColumnImpl(cardId, columnId)),
          },
          generation,
        );
      }
      return true;
    } catch (e) {
      this.error = `Failed to move card: ${e}`;
      return false;
    }
  }

  async updateCardScore(cardId: string, delta: number) {
    try {
      await this.db.updateCardScore(cardId, delta);
      await this.refreshDeck();
    } catch (e) {
      this.error = `Failed to update score: ${e}`;
    }
  }

  filterByTag(tagName: string) {
    this.activeTagFilter = tagName;
    const re = new RegExp(TAG_PATTERN, "g");
    const matchingIds: string[] = [];
    for (const cards of Object.values(this.cardsByColumn)) {
      for (const card of cards) {
        let match;
        re.lastIndex = 0;
        while ((match = re.exec(card.content)) !== null) {
          if (match[1] === tagName) {
            matchingIds.push(card.id);
            break;
          }
        }
      }
    }
    this.filteredCardIds = new Set(matchingIds);
  }

  clearTagFilter() {
    this.activeTagFilter = null;
    this.filteredCardIds = null;
  }

  async getTagSuggestions(prefix: string): Promise<Tag[]> {
    if (!this.currentDeck) return [];
    try {
      return await this.db.getTagSuggestions(this.currentDeck.id, prefix);
    } catch (e) {
      console.error("Failed to get tag suggestions:", e);
      return [];
    }
  }

  async getTrashItems(): Promise<TrashItem[]> {
    if (!this.currentDeck) return [];
    try {
      const [deletedColumns, deletedCards] = await Promise.all([
        this.db.getDeletedColumns(this.currentDeck.id),
        this.db.getDeletedCards(this.currentDeck.id),
      ]);

      const items: TrashItem[] = [];

      for (const column of deletedColumns) {
        items.push({
          type: "column",
          id: column.id,
          column,
          deletedAt: column.deleted_at ?? "",
        });
      }

      // Build column name lookup for active and deleted columns so we can
      // label cards regardless of whether their column is also deleted.
      const columnNames = new Map<string, string>();
      for (const col of this.columns) columnNames.set(col.id, col.name);
      for (const col of deletedColumns) columnNames.set(col.id, col.name);

      for (const card of deletedCards) {
        if (card.deleted_with_column) continue;
        items.push({
          type: "card",
          id: card.id,
          card,
          columnName: columnNames.get(card.column_id) ?? "",
          deletedAt: card.deleted_at ?? "",
        });
      }

      // Tiebreaker on id (ULIDs are lexicographically time-sortable) so
      // ordering is deterministic when two items share the same deleted_at.
      items.sort((a, b) => {
        const cmp = b.deletedAt.localeCompare(a.deletedAt);
        if (cmp !== 0) return cmp;
        return b.id.localeCompare(a.id);
      });
      return items;
    } catch (e) {
      this.error = `Failed to load trash: ${e}`;
      return [];
    }
  }

  async restoreTrashItem(item: TrashItem): Promise<boolean> {
    try {
      await this.restoreDeleted(item.type, item.id);
      return true;
    } catch (e) {
      this.error = `Failed to restore: ${e}`;
      return false;
    }
  }

  /** Shared by trash-palette restore and the undo-stack's redo-of-create /
   * undo-of-delete effects — both are "clear `deleted_at`" under the hood. */
  private async restoreDeleted(
    type: "card" | "column",
    id: string,
  ): Promise<void> {
    if (type === "column") {
      await this.db.restoreColumn(id);
    } else {
      await this.db.restoreCard(id);
    }
    this.removedHere.delete(id);
    this.onBoardEvent?.({ type: "restored" });
    // The snapshot commit also refreshes tags and re-applies the tag filter.
    await this.refreshDeck();
  }
}
