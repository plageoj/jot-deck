import {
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
import { getDatabase, type DatabaseBackend } from "#lib/db/index.ts";
import { FocusManager } from "./focusManager.svelte";
import { StaleUndoError, UndoStack } from "./undoStack";
import { ReporterStreamController } from "./reporterStream";
import { ExternalChangeEvents } from "./externalChangeEvents";
import { CardEditSessions, type EditSession } from "./cardEditSessions";
import type { ColumnRenameChanges } from "./columnRename";
import { describeBinding } from "./keybindings";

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
/** Shared `settings` key the MCP bridge reads to flag the `active` deck in
 * `list_decks` — a hint for agents, not a default (008-mcp-server.md).
 * Value: the deck ULID as JSON. Keep in sync with `setting::ACTIVE_DECK_KEY`
 * in crates/core. */
export const ACTIVE_DECK_SETTING_KEY = "active_deck_id";

const CARD_OCCUPIED_MESSAGE =
  "The card is being edited or streamed. Try again when that is finished.";
const CARD_DELETED_MESSAGE =
  "The card has already been deleted. This step was removed from the history.";

/** Everything the board shows for one deck, loaded off-state and committed at once. */
interface DeckSnapshot {
  deckId: string;
  columns: Column[];
  cardsByColumn: Record<string, Card[]>;
  tags: Tag[];
  rewrittenCardIds?: string[];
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
    this.db = await getDatabase();
    await this.loadDecks();
  }

  async loadDecks() {
    try {
      this.loading = true;
      this.deckLoadError = null;
      this.decks = await this.db.getAllDecks();
      if (this.decks.length === 0) {
        this.isFirstLaunch = this.getLastDeckId() === null;
        this.decks = [await this.createOnboardingDeck()];
      }
      if (this.decks.length > 0) {
        const lastDeckId = this.getLastDeckId();
        const lastDeck = lastDeckId
          ? this.decks.find((d) => d.id === lastDeckId)
          : null;
        await this.selectDeck(lastDeck ?? this.decks[0]);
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
    const deck = await this.db.createDeck({ name: "Getting Started" });
    const key = (sequence: string) => `\`${describeBinding({ sequence })}\``;

    const col1 = await this.db.createColumn({
      deck_id: deck.id,
      name: "Welcome",
    });
    const col2 = await this.db.createColumn({
      deck_id: deck.id,
      name: "Navigation",
    });
    const col3 = await this.db.createColumn({
      deck_id: deck.id,
      name: "Tips",
    });

    await this.db.createCard({
      column_id: col1.id,
      content:
        "**Welcome to Jot Deck!**\n\nA keyboard-centric note-taking app with a TweetDeck-style column layout.\n\nPress `?` to see all keybindings.",
    });
    await this.db.createCard({
      column_id: col1.id,
      content:
        "Each deck holds multiple columns, and each column holds cards.\n\nYou're looking at the **Getting Started** deck right now.",
    });

    await this.db.createCard({
      column_id: col2.id,
      content:
        `\`h\` / \`l\` — Move between columns\n\`j\` / \`k\` — Move between cards\n\`i\` or \`Enter\` — Edit a card\n${key("Ctrl+Enter")} — Save & exit edit\n\`Esc\` — Discard & exit edit`,
    });
    await this.db.createCard({
      column_id: col2.id,
      content:
        "`o` — New card below\n`O` — New card above\n`c` — New column\n`dd` — Delete card/column",
    });
    await this.db.createCard({
      column_id: col2.id,
      content:
        `${key("Ctrl+P")} — Switch deck\n${key("Ctrl+Shift+P")} — Command palette\n\`g n\` — Switch column\n\`/\` — Filter by tag`,
    });

    await this.db.createCard({
      column_id: col3.id,
      content:
        "Use #tags in your cards to organize and filter notes.\n\nTry typing #example in a card!",
    });
    await this.db.createCard({
      column_id: col3.id,
      content:
        `While editing, just type like a normal text editor.\n\n${key("Ctrl+Enter")} saves and \`Esc\` discards — then navigate cards with \`j\` / \`k\`.\n\nPrefer Vim? Enable **Vim mode** in Settings.`,
    });
    await this.db.createCard({
      column_id: col3.id,
      content:
        "Cards render **Markdown** by default: **bold**, *italic*, `code`, and [links](https://example.com).\n\nPrefer plain text? Turn off \"Render Markdown\" in Settings.",
    });
    await this.db.createCard({
      column_id: col3.id,
      content:
        "`f` / `+` — Increase card score\n`F` / `-` — Decrease card score\n\nUse **scores** to highlight important cards.",
    });

    return deck;
  }

  /**
   * Recreate the "Getting Started" onboarding deck on demand (via the command
   * palette). Non-destructive: the fresh deck is prepended to the list and
   * selected, leaving existing decks untouched. This is the only way back to
   * the onboarding content after first launch, since the delete-deck UI is
   * hidden when a single deck remains.
   */
  async restoreOnboardingDeck(): Promise<Deck | null> {
    try {
      const deck = await this.createOnboardingDeck();
      this.decks = [deck, ...this.decks];
      await this.selectDeck(deck);
      return deck;
    } catch (e) {
      this.error = `Failed to restore onboarding deck: ${e}`;
      return null;
    }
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

  /** Whether the board shows a committed snapshot of the selected deck. Data
   * mutations are only meaningful in this state. */
  get isDeckLoaded(): boolean {
    return (
      this.currentDeck !== null && this.loadedDeckId === this.currentDeck.id
    );
  }

  /**
   * The single load/commit path for the selected deck (deck switch, external
   * change, and every post-mutation refresh). Loads a complete snapshot without
   * touching reactive state, then commits it only if no newer load started and
   * the deck is still selected. Any failed fetch fails the whole snapshot, so
   * a partial result never replaces cards with empty columns: a loaded board is
   * kept as-is (error banner), and an unloaded deck shows the failure view.
   */
  async refreshDeck(): Promise<boolean> {
    const deckId = this.currentDeck?.id;
    if (!deckId) return false;
    const generation = ++this.deckLoadGeneration;
    const isCurrent = () =>
      generation === this.deckLoadGeneration &&
      this.currentDeck?.id === deckId;
    try {
      const snapshot = await this.loadSnapshot(deckId);
      if (!isCurrent()) return false;
      this.commitSnapshot(snapshot);
      return true;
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
    if (this.db.getDeckSnapshot) {
      return { deckId, ...(await this.db.getDeckSnapshot(deckId)) };
    }
    const columns = await this.db.getColumnsByDeck(deckId);
    const [cardEntries, tags] = await Promise.all([
      Promise.all(
        columns.map(
          async (col) => [col.id, await this.db.getCardsByColumn(col.id)] as const,
        ),
      ),
      this.db.getTagsByDeck(deckId),
    ]);
    return { deckId, columns, cardsByColumn: Object.fromEntries(cardEntries), tags };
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

  // --- External change observation (008-mcp-server.md) ---
  // The Rust side polls `PRAGMA data_version` (~1s) and emits `external-db-change`
  // when another process (CLI / MCP bridge) commits to the shared DB. Each
  // debounced observation bumps `externalChangeTick`; a single $effect in the
  // page reacts to that tick (and to the edit-focus state) and calls
  // `refreshDeck` when it's safe — one reactive source of truth, so
  // deferring during an edit and resuming after it need no separate flush path.

  /** Bumped (debounced) each time an external DB change is observed. Read from a
   * reactive $effect that decides when to actually reload. */
  externalChangeTick = $state(0);
  private readonly externalEvents = new ExternalChangeEvents({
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

  /** Subscribe to external DB changes (Tauri only). No-op in the browser (WASM)
   * backend, which is single-process. */
  async watchExternalChanges(): Promise<void> {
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

  async createDeck(): Promise<Deck | null> {
    try {
      const deck = await this.db.createDeck({ name: "New Deck" });
      this.decks = [deck, ...this.decks];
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
      FocusManager.clearStateFor(id);
      this.decks = this.decks.filter((d) => d.id !== id);
      if (this.currentDeck?.id === id) {
        if (this.decks.length > 0) {
          await this.selectDeck(this.decks[0]);
        } else {
          this.currentDeck = null;
          this.loadedDeckId = null;
          this.deckLoadError = null;
          this.columns = [];
          this.cardsByColumn = {};
          this.deckTags = [];
        }
      }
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
      this.columns = [...this.columns, col];
      this.cardsByColumn[col.id] = [];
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
        this.cardsByColumn[columnId] = [
          ...(this.cardsByColumn[columnId] || []),
          card,
        ];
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
    if (!this.editSessions.isActive(session)) {
      this.error = "Cannot save card: edit lock is not held";
      return false;
    }
    const newCardGeneration = this.newCardGenerations.get(session.cardId);
    if (newCardGeneration !== undefined && release && isBlank(content)) {
      return this.discardNewCard(session);
    }
    const previousContent = this.findCardContent(session.cardId);
    const generation = this.history.currentGeneration;
    try {
      await this.editSessions.save(session, content, release);
      await this.refreshDeckTags();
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
      return true;
    } catch (e) {
      this.error = `Failed to save card: ${e}`;
      return false;
    }
  }

  async cancelCardEdit(session: EditSession): Promise<boolean> {
    return this.finishCardEdit(session);
  }

  async finishCardEdit(session: EditSession): Promise<boolean> {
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
      this.error = `Failed to release card edit: ${e}`;
      // The session is kept so the UI can retry without abandoning the lock owner.
      return false;
    }
  }

  private async discardNewCard(session: EditSession): Promise<boolean> {
    try {
      await this.editSessions.discard(session);
    } catch (e) {
      this.error = `Failed to discard empty card: ${e}`;
      // The session is kept so the UI can retry without abandoning the lock owner.
      return false;
    }
    this.newCardGenerations.delete(session.cardId);
    // Drop it locally first: a failed reload keeps the previous snapshot.
    for (const [columnId, cards] of Object.entries(this.cardsByColumn)) {
      if (cards.some((c) => c.id === session.cardId)) {
        this.cardsByColumn[columnId] = cards.filter((c) => c.id !== session.cardId);
      }
    }
    await this.refreshDeck();
    return true;
  }

  private replaceCard(updatedCard: Card) {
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
        redo: () => this.restoreDeleted("column", id),
      },
      generation,
    );
  }

  private recordColumnDelete(id: string, generation: number): void {
    this.history.push(
      {
        undo: () => this.restoreDeleted("column", id),
        redo: () => this.deleteColumnImpl(id),
      },
      generation,
    );
  }

  private recordCardCreate(id: string, generation: number): void {
    this.history.push(
      {
        undo: () => this.deleteUnoccupiedCard(id),
        redo: () => this.restoreDeleted("card", id),
      },
      generation,
    );
  }

  private recordCardDelete(id: string, generation: number): void {
    this.history.push(
      {
        undo: () => this.restoreDeleted("card", id),
        redo: () => this.deleteUnoccupiedCard(id),
      },
      generation,
    );
  }

  /** Reload after this window deleted `cards`, then report those that are gone. */
  private async refreshAfterDelete(cards: Card[]): Promise<void> {
    await this.refreshDeck();
    const cardIds = cards
      .filter(({ id, content }) => content.trim() !== "" && this.findCardContent(id) === null)
      .map(({ id }) => id);
    if (cardIds.length > 0) this.onBoardEvent?.({ type: "cardsDeleted", cardIds });
  }

  private findCards(cardId: string): Card[] {
    return Object.values(this.cardsByColumn)
      .flat()
      .filter((card) => card.id === cardId);
  }

  private async deleteColumnImpl(columnId: string): Promise<void> {
    const cards = this.cardsByColumn[columnId] ?? [];
    await this.db.deleteColumn(columnId);
    await this.refreshAfterDelete(cards);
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
    const cards = this.findCards(cardId);
    await this.db.deleteCard(cardId);
    await this.refreshAfterDelete(cards);
  }

  /** Undo/redo effect that deletes a card: rejects while it is being edited or
   * streamed, since deleting it would lose the unfinished text. */
  private async deleteUnoccupiedCard(cardId: string): Promise<void> {
    const cards = this.findCards(cardId);
    const result = await this.db.deleteCardUnlessLocked(cardId);
    if (result === "locked") throw new Error(CARD_OCCUPIED_MESSAGE);
    // Already deleted means somebody else did it.
    await this.refreshAfterDelete(result === "already_deleted" ? [] : cards);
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
              await this.moveCardToColumnImpl(cardId, fromColumnId);
              if (fromPosition !== -1) {
                await this.moveCardImpl(cardId, fromPosition);
              }
            },
            redo: () => this.moveCardToColumnImpl(cardId, columnId),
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
    this.onBoardEvent?.({ type: "restored" });
    // The snapshot commit also refreshes tags and re-applies the tag filter.
    await this.refreshDeck();
  }
}
