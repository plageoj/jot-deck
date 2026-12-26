import type { DeckData } from "./deckData.svelte";
import type { FocusManager } from "./focusManager.svelte";
import type { OpenDeck } from "./deckSwitch";
import type { Card, Column, EditEntry } from "./types";
import { findAction, isValidPrefix } from "./keybindings";
import { isModifierOnly, normalizeKey, KeySequenceProcessor } from "./keyProcessor";
import { updaterStore } from "./updater.svelte";
import { executeGlobalAction } from "./actionDispatchHelpers";
import { BoardActionExecutors } from "./boardActionExecutors";
import { linkHintLabels, openExternalUrl } from "./externalLinks";

/** Actions that stay available while the selected deck is not loaded (switch
 * in progress or failed). Everything else would act on an empty board. */
const ACTIONS_WITHOUT_LOADED_DECK = new Set([
  "showCommandPalette",
  "showDeckPalette",
  "showSettings",
  "toggleTheme",
  "newDeck",
  "showKeybindings",
  "showAbout",
  "showReporters",
  "checkForUpdates",
  "reloadDeck",
]);

/** Palette commands that act on the board through UI callbacks rather than
 * `executeAction`, so they need the same guard. */
const BOARD_COMMANDS = new Set([
  "createColumn",
  "renameColumn",
  "editColumnDescription",
  "deleteColumn",
]);

export class ActionDispatcher {
  private readonly data: DeckData;
  private readonly focus: FocusManager;
  private readonly keyProcessor = new KeySequenceProcessor();
  private readonly boardActions: BoardActionExecutors;

  // Callbacks for actions that require UI interaction
  onRenameDeck: (() => void) | null = null;
  onDeleteDeck: (() => void) | null = null;
  onRenameColumn: (() => void) | null = null;
  onEditColumnDescription: (() => void) | null = null;
  onDeleteColumn: (() => void) | null = null;
  onStartTutorial: (() => void) | null = null;
  onStartEdit: (cardId: string, entry?: EditEntry) => void | Promise<void> = (cardId) =>
    this.focus.startEdit(cardId);

  /** Every action that shows another deck goes through this, so that the page can
   * save what is being edited first. */
  onSwitchDeck: (open: OpenDeck) => Promise<unknown> = (open) => open(async () => true);
  /** The user picked the deck that is on screen already. */
  onKeepDeck: (() => void) | null = null;

  /** Leave Alt+Left and Alt+Right to the browser, where they go back and forward. */
  ignoresHistoryKeys = false;

  constructor(data: DeckData, focus: FocusManager) {
    this.data = data;
    this.focus = focus;
    // The second `d` of a `dd` must not hit the card that took the place of the
    // one it was started on.
    focus.onFocusReplaced = () => this.keyProcessor.reset();
    this.boardActions = new BoardActionExecutors(() => ({
      data: this.data,
      focus: this.focus,
      focusedColumn: this.focusedColumn,
      focusedCards: this.focusedCards,
      focusedCard: this.focusedCard,
      startEdit: this.onStartEdit,
      renameColumn: this.onRenameColumn,
      runTask: (task) => this.runTask(task),
    }));
  }

  // ============================================
  // Focus context helpers
  // ============================================

  private get focusedColumn(): Column {
    return this.data.columns[this.focus.focusedColumnIndex];
  }

  private get focusedCards(): Card[] {
    return this.data.cardsByColumn[this.focusedColumn?.id] ?? [];
  }

  private get focusedCard(): Card {
    return this.focusedCards[this.focus.focusedCardIndex];
  }

  // ============================================
  // Keyboard handling
  // ============================================

  handleKeydown = (event: KeyboardEvent) => {
    const { focus, data } = this;

    if (focus.focusMode === "edit") return;
    if (
      this.ignoresHistoryKeys &&
      event.altKey &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    )
      return;

    // The board is about to change; see DeckData.restoring.
    if (data.restoring) {
      event.preventDefault();
      return;
    }

    // Skip if a palette is open (it handles its own keys)
    // Exception: palette triggers (Ctrl+P, Ctrl+Shift+P, F1) must still be processed
    if (focus.focusMode === "command") {
      this.handleCommandModeKey(event);
      return;
    }

    // Block all board shortcuts while cheatsheet is open
    if (focus.showCheatsheet) {
      this.handleCheatsheetKey(event);
      return;
    }

    // Settings / keybindings / about / reporters dialogs manage their own input — let them handle keys.
    if (
      focus.showSettings ||
      focus.showKeybindings ||
      focus.showAbout ||
      focus.showReporters
    )
      return;

    // Skip if focus is on input fields
    if (this.isEditableTarget(event.target as HTMLElement)) return;

    if (focus.linkHints && this.handleLinkHintKey(event)) return;

    // Cheatsheet trigger: ? or Ctrl+/ (Cmd+/ on macOS)
    if (this.toggleCheatsheetIfTrigger(event)) return;

    // Before the handlers below, so no binding takes over copying an error
    // message or empty-deck text.
    const key = normalizeKey(event);
    if (key && this.isNativeCopy(key)) return;

    if (data.deckLoadError || !this.boardAvailable) {
      this.handleDeckNotLoadedKey(event);
      return;
    }

    // Clear tag filter with Escape when active
    if (event.key === "Escape" && !event.metaKey && data.activeTagFilter) {
      event.preventDefault();
      data.clearTagFilter();
      return;
    }

    // No columns: treat keys as column-focus bindings and allow a whitelist
    // through (palette triggers, createColumn, undo). Other column-focus keys
    // have nothing to act on, so we ignore them.
    if (data.columns.length === 0) {
      this.handleNoColumnsKey(event);
      return;
    }

    if (!key) return;

    const result = this.keyProcessor.process(key, focus.focusMode);
    if (result.type === "action") {
      event.preventDefault();
      this.dispatchAction(result.action);
    } else if (result.type === "prefix") {
      event.preventDefault();
    }
  };

  /**
   * Native paste (Ctrl+V, Shift+Insert, Cmd+V, Edit menu) in card focus adds
   * the system clipboard's plain text as one card below the focused card.
   * Handled via the `paste` event so no clipboard-read permission is needed.
   */
  handlePaste = (event: ClipboardEvent) => {
    const { focus, data } = this;
    if (
      data.restoring ||
      focus.focusMode !== "card" ||
      focus.showCheatsheet ||
      focus.showSettings ||
      focus.showKeybindings ||
      focus.showAbout ||
      focus.showReporters ||
      data.deckLoadError ||
      !this.boardAvailable ||
      !this.focusedColumn ||
      this.isEditableTarget(event.target as HTMLElement) ||
      // Unlike keydown, dialogs don't stop paste events, so check for any open one.
      document.querySelector("dialog[open]")
    )
      return;
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (!text.trim()) return;
    event.preventDefault();
    this.runTask(this.boardActions.pasteTextBelow(text));
  };

  private handleCommandModeKey(event: KeyboardEvent) {
    const key = normalizeKey(event);
    if (!key) return;
    const action = findAction(key, "column");
    if (action === "showCommandPalette" || action === "showDeckPalette") {
      event.preventDefault();
      this.dispatchAction(action);
    }
  }

  private handleCheatsheetKey(event: KeyboardEvent) {
    if (
      (event.key === "Escape" && !event.metaKey) ||
      this.isCheatsheetTrigger(event)
    ) {
      event.preventDefault();
      this.focus.showCheatsheet = false;
    }
  }

  /** `?` or Ctrl+/, plus Cmd+/ on macOS. Cmd+? stays with the macOS Help menu. */
  private isCheatsheetTrigger(event: KeyboardEvent): boolean {
    if (event.metaKey) return normalizeKey(event) === "Meta+/";
    return (
      event.key === "?" ||
      (event.key === "/" && (event.shiftKey || event.ctrlKey))
    );
  }

  /** Cmd+c / Cmd+x with text selected copies or cuts that text, not the card. */
  private isNativeCopy(key: string): boolean {
    return (
      (key === "Meta+c" || key === "Meta+x") &&
      !!globalThis.getSelection()?.toString()
    );
  }

  /** Whether a Cmd / Win press is one Jot Deck reacts to on the board, so the
   * OS must not also act on it. */
  private claimsMetaKey(event: KeyboardEvent): boolean {
    if (this.isCheatsheetTrigger(event)) return true;
    const key = normalizeKey(event);
    if (!key || this.isNativeCopy(key)) return false;
    const mode = this.focus.focusMode;
    return findAction(key, mode) !== null || isValidPrefix(key, mode);
  }

  /**
   * Link hint mode: typing a hint's label (one digit, or two once there are
   * ten or more links) opens that link; a digit that starts a longer label
   * narrows the hints. Any other key dismisses the hints and is swallowed, so
   * Escape (or a stray key) never acts on the board; Cmd / Win combos that are
   * no shortcut of ours still reach the OS. Hints left behind by a
   * focus change are dropped and the key is processed normally. Returns
   * whether the key was consumed.
   */
  private handleLinkHintKey(event: KeyboardEvent): boolean {
    const hints = this.focus.linkHints;
    this.focus.linkHints = null;
    if (
      !hints ||
      this.focus.focusMode !== "card" ||
      this.focusedCard?.id !== hints.cardId
    ) {
      return false;
    }
    if (isModifierOnly(event)) {
      // Modifier-only press: keep the hints up.
      this.focus.linkHints = hints;
      return true;
    }
    if (!event.metaKey || this.claimsMetaKey(event)) event.preventDefault();
    const plainDigit =
      /^\d$/.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey;
    if (!plainDigit) return true;
    const typed = hints.typed + event.key;
    const labels = linkHintLabels(hints.links.length);
    const index = labels.indexOf(typed);
    if (index !== -1) {
      this.runTask(openExternalUrl(hints.links[index].url));
    } else if (labels.some((label) => label.startsWith(typed))) {
      this.focus.linkHints = { ...hints, typed };
    }
    return true;
  }

  private isEditableTarget(target: HTMLElement): boolean {
    return (
      target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable
    );
  }

  private toggleCheatsheetIfTrigger(event: KeyboardEvent): boolean {
    if (this.isCheatsheetTrigger(event)) {
      event.preventDefault();
      this.focus.showCheatsheet = !this.focus.showCheatsheet;
      return true;
    }
    return false;
  }

  /** False while a selected deck has no committed snapshot. With no deck at
   * all the board is "available" so the no-columns whitelist still applies. */
  private get boardAvailable(): boolean {
    return !this.data.currentDeck || this.data.isDeckLoaded;
  }

  /** Failure view / deck switch in progress: Enter or r retries a failed
   * load (fixed keys, not customizable); otherwise only palettes and dialogs. */
  private handleDeckNotLoadedKey(event: KeyboardEvent) {
    if (
      this.data.deckLoadError &&
      (event.key === "Enter" || event.key === "r") &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      event.preventDefault();
      this.reloadDeck();
      return;
    }
    const key = normalizeKey(event);
    if (!key) return;
    const action = findAction(key, "column");
    if (action && ACTIONS_WITHOUT_LOADED_DECK.has(action)) {
      event.preventDefault();
      this.dispatchAction(action);
    }
  }

  private handleNoColumnsKey(event: KeyboardEvent) {
    const key = normalizeKey(event);
    if (!key) return;
    // Run through the sequence processor so a multi-key remap (e.g. `zz` for
    // renameDeck) still works; a pending prefix is held like on the board.
    const result = this.keyProcessor.process(key, "column");
    if (result.type === "prefix") {
      event.preventDefault();
      return;
    }
    const action = result.type === "action" ? result.action : null;
    if (
      action === "showDeckPalette" ||
      action === "showCommandPalette" ||
      action === "showSettings" ||
      action === "toggleTheme" ||
      action === "newDeck" ||
      action === "renameDeck" ||
      action === "showActivity" ||
      action === "undo" ||
      action === "redo"
    ) {
      event.preventDefault();
      this.dispatchAction(action);
    } else if (action === "createColumn") {
      event.preventDefault();
      this.runTask(this.executeColumnAction("createColumn"));
    }
  }

  // ============================================
  // Action dispatch
  // ============================================

  async executeAction(action: string) {
    if (!this.boardAvailable && !ACTIONS_WITHOUT_LOADED_DECK.has(action)) return;

    if (action === "checkForUpdates") {
      // Surface the result inline in the About dialog, then kick off the
      // check — a manual check that finds nothing is otherwise silent.
      this.focus.showAbout = true;
      void updaterStore.check();
      return;
    }

    if (action === "renameDeck") {
      this.onRenameDeck?.();
      return;
    }

    if (action === "newDeck") {
      await this.onSwitchDeck((mayOpen) => this.data.createDeck(mayOpen));
      return;
    }

    const globalAction = executeGlobalAction(action, this.data, this.focus);
    if (globalAction === true) return;
    if (globalAction instanceof Promise && (await globalAction)) return;

    const [actionName, param] = action.split(":");

    if (actionName === "jumpToColumn") {
      this.jumpToColumn(param);
      return;
    }

    if (this.focus.focusMode === "column") {
      await this.executeColumnAction(actionName, param);
    } else if (this.focus.focusMode === "card") {
      await this.executeCardAction(actionName, param);
    }
  }

  private dispatchAction(action: string) {
    this.runTask(this.executeAction(action));
  }

  createDeck() {
    this.dispatchAction("newDeck");
  }

  /** Reload the selected deck (or the deck list if that failed to load). */
  reloadDeck() {
    this.dispatchAction("reloadDeck");
  }

  private runTask(task: Promise<unknown>) {
    void task.catch((error) => {
      this.data.error = `Failed to execute action: ${error}`;
    });
  }

  // ============================================
  // Column focus actions
  // ============================================

  async executeColumnAction(action: string, _param?: string) {
    await this.boardActions.executeColumnAction(action);
  }

  // ============================================
  // Card focus actions
  // ============================================

  async executeCardAction(action: string, _param?: string) {
    await this.boardActions.executeCardAction(action);
  }

  // ============================================
  // Shared actions
  // ============================================

  private jumpToColumn(param?: string) {
    if (param === undefined) return;
    const { data, focus } = this;
    const targetIndex = Number.parseInt(param, 10);
    if (targetIndex < 0 || targetIndex >= data.columns.length) return;
    if (targetIndex === focus.focusedColumnIndex) return;

    if (focus.focusMode === "card") {
      focus.saveCurrentCardIndex();
    }
    focus.focusedColumnIndex = targetIndex;
    if (focus.focusMode === "card") {
      focus.restoreCardIndex();
      const cards = data.cardsByColumn[data.columns[targetIndex].id] ?? [];
      if (cards.length === 0) focus.focusMode = "column";
    }
    focus.scrollToFocusedColumn();
  }

  // ============================================
  // Command palette
  // ============================================

  executeCommand(action: string) {
    this.focus.closePalette();
    if (!this.boardAvailable && BOARD_COMMANDS.has(action)) return;
    switch (action) {
      case "restoreOnboarding":
        this.runTask(
          this.onSwitchDeck((mayOpen) => this.data.restoreOnboardingDeck(mayOpen)),
        );
        break;
      case "renameDeck":
        this.onRenameDeck?.();
        break;
      case "deleteDeck":
        this.onDeleteDeck?.();
        break;
      case "createColumn":
        this.runTask(this.createColumnFromPalette());
        break;
      case "renameColumn":
        this.onRenameColumn?.();
        break;
      case "editColumnDescription":
        this.onEditColumnDescription?.();
        break;
      case "deleteColumn":
        this.onDeleteColumn?.();
        break;
      case "showShortcuts":
        this.focus.showCheatsheet = true;
        break;
      case "startTutorial":
        this.onStartTutorial?.();
        break;
      default:
        this.dispatchAction(action);
        break;
    }
  }

  private async createColumnFromPalette() {
    await this.boardActions.createColumnFromPalette();
  }

  // ============================================
  // Deck palette
  // ============================================

  selectDeckFromPalette(deckId: string) {
    this.focus.closePalette();
    const deck = this.data.decks.find((d) => d.id === deckId);
    if (!deck) return;
    // Re-selecting the current deck retries it when it failed to load.
    if (deck.id !== this.data.currentDeck?.id || !this.data.isDeckLoaded) {
      // Focus indices and mode are restored from persisted state via the
      // setCurrentDeck/clampToLoadedDeck effects in +page.svelte.
      this.runTask(this.onSwitchDeck(() => this.data.selectDeck(deck)));
    } else {
      this.onKeepDeck?.();
    }
  }

  // ============================================
  // Column palette
  // ============================================

  selectColumnFromPalette(columnIndex: number) {
    const { focus, data } = this;
    const wasFocusMode = focus.previousFocusMode;
    focus.closePalette();
    if (columnIndex !== focus.focusedColumnIndex) {
      focus.saveCurrentCardIndex();
      focus.focusedColumnIndex = columnIndex;
      if (wasFocusMode === "card") {
        focus.restoreCardIndex();
        const cards =
          data.cardsByColumn[data.columns[focus.focusedColumnIndex]?.id] ?? [];
        if (cards.length === 0) {
          focus.focusMode = "column";
        }
      }
      focus.scrollToFocusedColumn();
    }
  }

  destroy() {
    this.keyProcessor.destroy();
  }
}
