<script lang="ts">
  import { onMount, onDestroy, tick, untrack, type Component } from "svelte";
  import {
    AboutDialog,
    ActivityPalette,
    Deck as DeckComponent,
    ColumnPalette,
    CommandPalette,
    ConfirmDialog,
    DeckSwitcher,
    DemoBanner,
    ErrorBanner,
    KeybindingCheatsheet,
    KeybindingsDialog,
    McpColumnsDialog,
    RenameDialog,
    ReportersDialog,
    SettingsDialog,
    TagFilterBar,
    TagPalette,
    TouchNotice,
    TrashPalette,
    UpdateBanner,
  } from "#lib/components/index.ts";
  import { DeckData, type EditSession } from "#lib/deckData.svelte.ts";
  import { DeckHistory } from "#lib/deckHistory.ts";
  import { DeckSwitch, type OpenDeck } from "#lib/deckSwitch.ts";
  import { CursorMemory } from "#lib/cursorMemory.ts";
  import {
    columnRenameToCommit,
    type ColumnRename,
    type ColumnRenameField,
  } from "#lib/columnRename.ts";
  import { loadTutorial } from "#lib/tutorial/loader.ts";
  import { FocusManager } from "#lib/focusManager.svelte.ts";
  import { ActionDispatcher } from "#lib/actionDispatcher.svelte.ts";
  import {
    applySettingsToDocument,
    settingsStore,
  } from "#lib/settings.svelte.ts";
  import { updaterStore } from "#lib/updater.svelte.ts";
  import { formatBinding } from "#lib/keybindings.ts";
  import { isWebDemo } from "#lib/webDemo.ts";
  import type { Column, Deck, EditEntry, OpenEditor, TrashItem } from "#lib/types.ts";
  import "#lib/styles/theme.css";
  import {
    afterNextPaint,
    markStartup,
    reportStartup,
    startupTraceEnabled,
  } from "#lib/startupTrace.ts";
  import { ExternalChangeApplier } from "#lib/externalChangeApplier.ts";
  import { loadCardEditor } from "#lib/cardEditorLoader.ts";

  markStartup("page_script");

  const data = new DeckData();
  const focus = new FocusManager(data);
  const actions = new ActionDispatcher(data, focus);

  // The title suffix is the productName, which tauri.conf.preview.json
  // overrides to "Jot Deck Preview". Under Tauri it stays null until
  // getName() resolves so setTitle never clobbers the config title with the
  // Production name.
  const isTauri = "__TAURI_INTERNALS__" in window;
  const browserAppName = isWebDemo() ? "Jot Deck — Web demo" : "Jot Deck";
  let appName = $state<string | null>(isTauri ? null : browserAppName);

  const deckSwitch = new DeckSwitch(leaveDeck);

  // URLs and the back button (docs/010-web-app.md).
  const deckHistory = isTauri
    ? null
    : new DeckHistory({
        currentDeckId: () => data.currentDeck?.id ?? null,
        hasDeck: (id) => data.decks.some((deck) => deck.id === id),
        openDeck: (id) => {
          const deck = data.decks.find((deck) => deck.id === id);
          if (deck) void data.selectDeck(deck);
        },
        chooseDeck: () => deckSwitch.choose(),
        onMissingDeck: () => void data.reportMissingDeck(),
      });
  if (deckHistory) {
    data.getRequestedDeckId = () => deckHistory.requestedDeckId;
    // On macOS, browsers use Cmd instead.
    actions.ignoresHistoryKeys = !navigator.userAgent.includes("Mac");
  }

  // A phone or tablet has no keyboard to drive the board with; say so once
  // (docs/009-web-demo.md). Dismissing it leaves the board usable.
  let showTouchNotice = $state(
    !isTauri && window.matchMedia("(pointer: coarse) and (max-width: 768px)").matches,
  );

  // Loaded on demand, so that the desktop app gets none of the browser database.
  let DatabaseNotices = $state.raw<Component<{ deckName: string | null }> | null>(null);
  if (!isTauri) {
    import("#lib/components/DatabaseNotices.svelte")
      .then((module) => (DatabaseNotices = module.default))
      .catch((e) => console.error("Failed to load the database notices:", e));
  }

  if (isTauri) {
    import("@tauri-apps/api/app")
      .then(({ getName }) => getName())
      .then((name) => (appName = name))
      .catch((e) => {
        console.error("Failed to get app name:", e);
        appName = "Jot Deck";
      });
  }

  let windowTitle = $derived(
    appName === null
      ? null
      : data.currentDeck
        ? `${data.currentDeck.name} - ${appName}`
        : appName,
  );

  // Chain setTitle calls so they apply in effect order. Separate dynamic
  // imports can resolve out of order on a cold start, letting an earlier
  // title (e.g. before the deck loads) overwrite the latest one.
  let titleSync: Promise<void> = Promise.resolve();

  $effect(() => {
    const title = windowTitle;
    if (title === null) return;
    document.title = title;
    if (isTauri) {
      titleSync = titleSync
        .then(() => import("@tauri-apps/api/window"))
        .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(title))
        .catch((e) => console.error("Failed to set window title:", e));
    }
  });

  // The Reporters dialog is per-deck, so it unmounts if the deck disappears
  // (deleting the last deck) — without ever running its onClose. The flag would
  // stay set, and ActionDispatcher suppresses every board keybinding while it
  // is, leaving the board deaf with no dialog to take the keys. Clear it here.
  $effect(() => {
    if (!data.currentDeck) focus.showReporters = false;
  });

  // Persist & restore focus state per deck. Switching the deck reassigns
  // FocusManager's persistence target (saving prior state, then loading the
  // new deck's saved state). Clamping to actual column/card counts waits for
  // `loadedDeckId` so it runs against the freshly loaded column list.
  let restoredForDeckId = $state<string | null>(null);
  // Derived, so that renaming the deck does not count as switching it.
  const currentDeckId = $derived(data.currentDeck?.id ?? null);
  $effect(() => {
    const deckId = currentDeckId;
    untrack(() => {
      focus.setCurrentDeck(deckId);
      deckHistory?.follow(deckId);
    });
    restoredForDeckId = null;
  });

  $effect(() => {
    const loaded = data.loadedDeckId;
    if (
      !FocusManager.shouldClampForLoadedDeck({
        loaded,
        restoredForDeckId,
        currentDeckId,
      })
    ) {
      return;
    }
    focus.clampToLoadedDeck();
    restoredForDeckId = loaded;
    tick().then(() => {
      if (data.loadedDeckId === loaded) focus.scrollToFocusedColumn();
    });
  });

  // Save state on focus changes once the active deck has been restored.
  $effect(() => {
    void focus.focusedColumnIndex;
    void focus.focusedCardIndex;
    void focus.lastFocusedCardByColumn;
    if (restoredForDeckId) focus.persistCurrent();
  });

  let deckComponent = $state<DeckComponent | null>(null);
  // Raw: DeckData tracks sessions by object identity, so the editor must
  // receive the exact object it returned — not a deep $state proxy of it.
  let editSession = $state.raw<EditSession | null>(null);
  /** An editor-less session whose release is in flight; no editor may mount for it. */
  let releasingEditSession = $state.raw<EditSession | null>(null);
  let editEntry = $state<EditEntry>("start");
  const cursorMemory = new CursorMemory();
  let openEditor: OpenEditor | null = null;
  let editTransition = Promise.resolve();

  // Settings: hydrate from SQLite, then apply reactively whenever the store
  // changes (theme attribute + font CSS variables on <html>). The first apply
  // runs against defaults; the second runs once the DB load resolves.
  $effect(() => {
    applySettingsToDocument(settingsStore.state);
  });

  let pageMounted = false;

  let Tutorial = $state.raw<Awaited<ReturnType<typeof loadTutorial>> | null>(null);
  let tutorialRef = $state<{ focusControls: () => void } | null>(null);
  let tutorialEntry = $state<"firstLaunch" | "manual" | null>(null);

  /** Resolves once the saved settings are in the store. */
  let settingsReady: Promise<void> = Promise.resolve();

  /** Asked for by the user, or offered on the very first launch. */
  async function openTutorial(entry: "firstLaunch" | "manual") {
    if (tutorialEntry) {
      // The dialog this was asked from still holds focus until it unmounts.
      await tick();
      tutorialRef?.focusControls();
      return;
    }
    try {
      // The tutorial saves its progress with all the settings, so starting it
      // earlier would overwrite the saved ones with defaults.
      const [component] = await Promise.all([loadTutorial(), settingsReady]);
      if (!pageMounted || tutorialEntry) return;
      Tutorial = component;
      tutorialEntry = entry;
    } catch (e) {
      console.error("Failed to load the tutorial:", e);
      if (entry === "manual") data.error = "Failed to load the tutorial. Try again.";
    }
  }

  function offerTutorial() {
    const { prompted, completed } = settingsStore.state.tutorial;
    // A device without a keyboard has already been told the app needs one.
    if (data.isFirstLaunch && !prompted && !completed && !showTouchNotice) {
      void openTutorial("firstLaunch");
    }
  }

  onMount(async () => {
    pageMounted = true;
    focus.onScrollToColumn = (index) => deckComponent?.scrollToColumn(index);
    actions.onRenameDeck = () => {
      if (data.currentDeck) handleRenameDeck(data.currentDeck);
    };
    actions.onDeleteDeck = () => {
      if (data.currentDeck) handleDeleteDeck(data.currentDeck);
    };
    actions.onRenameColumn = () => {
      const col = data.columns[focus.focusedColumnIndex];
      if (col) handleRenameColumn(col);
    };
    actions.onEditColumnDescription = () => {
      const col = data.columns[focus.focusedColumnIndex];
      if (col) handleRenameColumn(col, "description");
    };
    actions.onDeleteColumn = () => {
      const col = data.columns[focus.focusedColumnIndex];
      if (col) handleDeleteColumn(col);
    };
    actions.onStartTutorial = () => void openTutorial("manual");
    actions.onStartEdit = startCardEdit;
    actions.onSwitchDeck = switchDeck;
    actions.onKeepDeck = () => {
      deckSwitch.choose();
      deckHistory?.restore();
    };
    window.addEventListener("keydown", actions.handleKeydown);
    window.addEventListener("paste", actions.handlePaste);
    deckHistory?.start();
    markStartup("mounted");
    settingsReady = settingsStore.load();
    await Promise.all([data.init(), settingsReady]);
    if (!pageMounted) return;
    if (startupTraceEnabled && data.deckLoadError) {
      // Report the failure so the measurement script rejects the run
      // instead of timing it as a successful startup.
      void reportStartup({ error: data.deckLoadError });
    } else {
      markStartup("data_loaded");
      void tick()
        .then(afterNextPaint)
        .then(() => {
          markStartup("board_painted");
          // CodeMirror stays out of the startup chunk; fetch it now that the
          // board is on screen so the first edit doesn't wait on it. A failed
          // preload is retried by the first edit.
          loadCardEditor().catch(() => {});
          offerTutorial();
          if (!startupTraceEnabled) return;
          return reportStartup({
            columns: data.columns.length,
            cards: Object.values(data.cardsByColumn).reduce((n, cards) => n + cards.length, 0),
          });
        });
    }
    // React to writes from other processes (CLI / MCP bridge) or browser tabs.
    void data.watchExternalChanges();
    // Non-blocking and silent on failure (e.g. offline) — a check error only
    // shows in the About dialog, never throws out of mount. A failed check is
    // retried when the network comes back.
    window.addEventListener("online", updaterStore.handleOnline);
    void updaterStore.check();
  });

  // Apply external changes when a new tick arrives and nothing is in progress
  // that a changed board would disturb: an open editor (even without focus), a
  // column rename, or a list to pick from by position. The effect also reads
  // that state, so a deferred change is applied as soon as the user is done —
  // no separate flush path.
  const isBoardFree = () =>
    (focus.focusMode === "column" || focus.focusMode === "card") &&
    editSession === null &&
    columnRename === null &&
    !focus.showKeybindings &&
    // It reloads the board itself once it is done.
    !data.restoring;
  const externalChanges = new ExternalChangeApplier({
    isFree: isBoardFree,
    apply: async (mayApply) => {
      const areLoaded = await Promise.all([
        data.applyExternalChange(mayApply),
        settingsStore.refresh(),
      ]);
      return areLoaded.every(Boolean);
    },
  });
  $effect(() => {
    const tick = data.externalChangeTick;
    if (isBoardFree()) untrack(() => void externalChanges.update(tick));
  });

  onDestroy(() => {
    pageMounted = false;
    window.removeEventListener("keydown", actions.handleKeydown);
    window.removeEventListener("paste", actions.handlePaste);
    window.removeEventListener("online", updaterStore.handleOnline);
    deckHistory?.stop();
    actions.destroy();
    data.stopWatchingExternalChanges();
  });

  let renamingDeck = $state<Deck | null>(null);
  // An empty deck resolves keys in column focus only (see handleNoColumnsKey).
  const renameDeckShortcut = $derived(settingsStore.shortcutLabel("renameDeck", ["column"]));
  let deletingDeck = $state<Deck | null>(null);
  let pickingMcpColumns = $state(false);
  // In-place column rename. The draft lives here so starting another edit can
  // commit it, the way a card editor saves before another one opens.
  let columnRename = $state<ColumnRename | null>(null);
  let deletingColumn = $state<Column | null>(null);
  // External changes do not wait for these confirmations. Once their column or
  // deck was deleted elsewhere, there is nothing left to confirm.
  $effect(() => {
    const [column, deck] = [deletingColumn, deletingDeck];
    if (column && !data.columns.some(({ id }) => id === column.id)) deletingColumn = null;
    if (deck && !data.decks.some(({ id }) => id === deck.id)) deletingDeck = null;
  });
  let trashItems = $state<TrashItem[]>([]);
  let trashRequestId = 0;

  $effect(() => {
    if (focus.activePalette === "trash") {
      const requestId = ++trashRequestId;
      data.getTrashItems().then((items) => {
        // Drop late results if the palette has since closed or refetched.
        if (requestId === trashRequestId) {
          trashItems = items;
        }
      });
    } else {
      trashRequestId++;
      trashItems = [];
    }
  });

  function isCardFocused(cardId: string) {
    const column = data.columns[focus.focusedColumnIndex];
    return data.cardsByColumn[column?.id]?.[focus.focusedCardIndex]?.id === cardId;
  }

  function startCardEdit(cardId: string, entry: EditEntry = "start") {
    commitColumnRename();
    const transition = editTransition.then(() => startCardEditImpl(cardId, entry));
    editTransition = transition.catch(() => {});
    return transition;
  }

  async function startCardEditImpl(cardId: string, entry: EditEntry) {
    if (editSession?.cardId === cardId) return;
    if (editSession && !(await exitActiveEditor(editSession))) {
      data.keepNewCard(cardId);
      return;
    }
    const session = await data.startCardEdit(cardId);
    if (!session) return;
    if (isCardFocused(cardId)) {
      editEntry = cursorMemory.resolve(cardId, entry, data.findCardContent(cardId));
      editSession = session;
      focus.startEdit(cardId);
    } else {
      // Navigation may have moved focus while the asynchronous lock request was
      // in flight. Do not enter an editor the user no longer selected.
      await data.finishCardEdit(session);
    }
  }

  async function exitActiveEditor(session: EditSession): Promise<boolean> {
    // A mounted editor owns the only copy of its unsaved document. Let its
    // terminal callback commit and release before changing the focused editor.
    const exited = openEditor
      ? await openEditor.exit()
      : await releaseWithoutEditor(session);
    if (exited && editSession === session) {
      editSession = null;
      openEditor = null;
      focus.exitEdit();
    }
    return exited;
  }

  async function switchDeck(open: OpenDeck) {
    const choice = deckSwitch.choose();
    if (await choice.mayOpen()) await open(choice.mayOpen);
    // The URL follows the deck on screen in an effect.
    await tick();
    if (choice.isLast()) deckHistory?.restore();
  }

  function closeDeckOverlays() {
    if (focus.focusMode === "command") focus.closePalette();
    else focus.activePalette = null;
    focus.showReporters = false;
    renamingDeck = null;
    deletingDeck = null;
    deletingColumn = null;
    pickingMcpColumns = false;
  }

  /** Before another deck is shown at the user's request: save what is being
   * edited, and close what refers to the deck on screen. False if saving failed,
   * which leaves the input open. */
  async function leaveDeck(): Promise<boolean> {
    closeDeckOverlays();

    const rename = columnRename ?? renameSave?.rename;
    if (rename && !(await commitColumnRename())) {
      columnRename ??= { ...rename, focusRequest: rename.focusRequest + 1 };
      return false;
    }
    let hasLeft = true;
    const transition = editTransition.then(async () => {
      if (editSession) hasLeft = await exitActiveEditor(editSession);
    });
    editTransition = transition.catch(() => {});
    await transition;
    // The user may have opened another one while saving took long.
    if (hasLeft) closeDeckOverlays();
    focus.persistCurrent();
    return hasLeft;
  }

  async function releaseWithoutEditor(session: EditSession): Promise<boolean> {
    // The editor may still be loading. Keep it from mounting mid-release: its
    // input would be dropped once the session ends and unmounts it.
    releasingEditSession = session;
    try {
      return await data.finishCardEdit(session);
    } finally {
      if (releasingEditSession === session) releasingEditSession = null;
    }
  }

  function handleRenameDeck(deck: Deck) {
    renamingDeck = deck;
  }

  function handleDeleteDeck(deck: Deck) {
    deletingDeck = deck;
  }

  /** Opens the header edit, or refocuses it when already open for `column`.
   * Without a `field`, a refocus returns to the input last used. */
  function handleRenameColumn(column: Column, field?: ColumnRenameField) {
    const current = columnRename;
    if (current?.columnId === column.id) {
      columnRename = {
        ...current,
        field: field ?? current.field,
        focusRequest: current.focusRequest + 1,
      };
      return;
    }
    commitColumnRename();
    const deckId = data.currentDeck?.id;
    if (!deckId) return;
    columnRename = {
      deckId,
      columnId: column.id,
      originalName: column.name,
      originalDescription: column.description ?? "",
      draft: column.name,
      descriptionDraft: column.description ?? "",
      field: field ?? "name",
      focusRequest: 1,
    };
  }

  /** The rename being saved. Its input is closed already. */
  let renameSave: { rename: ColumnRename; isSaved: Promise<boolean> } | null = null;

  /** Whether nothing was left to save or saving succeeded. Without an open
   * input, that of a rename still being saved. */
  async function commitColumnRename(): Promise<boolean> {
    const rename = columnRename;
    if (!rename) return renameSave?.isSaved ?? true;
    columnRename = null;
    const changes = columnRenameToCommit(rename, data.currentDeck?.id ?? null, data.columns);
    if (!changes) return true;
    const isSaved = data.editColumn(rename.columnId, changes).then((column) => column !== null);
    const save = { rename, isSaved };
    renameSave = save;
    try {
      return await isSaved;
    } finally {
      if (renameSave === save) renameSave = null;
    }
  }

  // A deck switch unmounts the rename input; save its draft the way a card
  // editor unmounted by the switch saves its document.
  $effect(() => {
    if (columnRename && columnRename.deckId !== data.currentDeck?.id) commitColumnRename();
  });

  // The browser asks before the page goes away with unsaved input. Only listened
  // for while editing, because it can keep the page out of the back/forward cache.
  const isEditing = $derived(editSession !== null || columnRename !== null);
  $effect(() => {
    if (isTauri || !isEditing) return;
    addEventListener("beforeunload", confirmLosingInput);
    return () => removeEventListener("beforeunload", confirmLosingInput);
  });

  function confirmLosingInput(event: BeforeUnloadEvent) {
    // Where nothing is saved, there is nothing to go back for.
    if (data.isTemporary) return;
    const isRenamed =
      columnRename !== null &&
      columnRenameToCommit(columnRename, data.currentDeck?.id ?? null, data.columns) !== null;
    if (isRenamed || openEditor?.hasUnsavedChanges()) event.preventDefault();
  }

  function handleDeleteColumn(column: Column) {
    deletingColumn = column;
  }

  // While a palette is open, the header keeps the look of the mode it returns to.
  const boardFocusMode = $derived.by((): "column" | "card" => {
    const mode = focus.focusMode === "command" ? focus.previousFocusMode : focus.focusMode;
    return mode === "column" ? "column" : "card";
  });

  let totalCardCount = $derived(
    Object.values(data.cardsByColumn).reduce((sum, cards) => sum + cards.length, 0),
  );
</script>

<main class="app" inert={data.restoring}>
  {#if isWebDemo()}
    <DemoBanner />
  {/if}
  <UpdateBanner />
  <!-- The error screen below already tells what these would. -->
  {#if DatabaseNotices && !data.databaseError}
    <DatabaseNotices deckName={data.currentDeck?.name ?? null} />
  {/if}
  <header class="header">
    <h1>{data.currentDeck?.name ?? "Jot Deck"}</h1>
    <button onclick={() => focus.openPalette("deck")} title="Manage Decks ({formatBinding({ sequence: 'Ctrl+P' })})"
      >Manage Decks</button
    >
    <button onclick={() => data.createColumn()} disabled={!data.isDeckLoaded}
      >New Column</button
    >
    <button
      onclick={() => (focus.showReporters = true)}
      disabled={!data.currentDeck}
      title="Manage Reporters (g r)">Reporters</button
    >
    <button
      class="header-spacer"
      onclick={() => (focus.showSettings = true)}
      title="Settings ({formatBinding({ sequence: 'Ctrl+,' })})"
      aria-label="Open settings">Settings</button
    >
  </header>

  {#if data.error}
    <ErrorBanner message={data.error} onDismiss={() => (data.error = null)} />
  {/if}

  {#if data.activeTagFilter}
    <TagFilterBar
      tagName={data.activeTagFilter}
      onClear={() => data.clearTagFilter()}
    />
  {/if}

  {#if data.loading}
    <div class="status">Loading...</div>
  {:else if data.databaseError}
    <div class="status error" role="alert">
      <p>Jot Deck could not open its database.</p>
      <p>{data.databaseError}</p>
      <button onclick={() => location.reload()}>Reload</button>
    </div>
  {:else if data.deckLoadError}
    <div class="status error" role="alert">
      <p>{data.deckLoadError}</p>
      <button onclick={() => actions.reloadDeck()}>Retry (Enter)</button>
    </div>
  {:else if !data.currentDeck}
    <div class="status">
      <p>No decks yet. Create your first deck!</p>
      <button onclick={() => actions.createDeck()}>Create Deck</button>
    </div>
  {:else if !data.isDeckLoaded}
    <!-- Deck switch in progress: keep the board blank rather than flashing
         the empty-deck prompt for a deck that may well have columns. -->
    <div class="status"></div>
  {:else if data.columns.length === 0}
    <div class="status">
      <p>No columns in this deck. Create your first column!</p>
      <button onclick={() => data.createColumn()}>Create Column</button>
      {#if renameDeckShortcut}
        <p class="status-hint">Press <kbd>{renameDeckShortcut}</kbd> to rename this deck.</p>
      {/if}
    </div>
  {:else}
    <DeckComponent
      bind:this={deckComponent}
      columns={data.columns}
      cardsByColumn={data.cardsByColumn}
      focusedColumnIndex={focus.focusedColumnIndex}
      focusMode={boardFocusMode}
      focusedCardIndex={focus.focusMode === "card" ? focus.focusedCardIndex : -1}
      editingCardId={focus.editingCardId}
      editSession={editSession === releasingEditSession ? null : editSession}
      {editEntry}
      streamingText={data.streamingText}
      rewrittenContent={data.rewrittenContent}
      linkHints={focus.focusMode === "card" ? focus.linkHints : null}
      onAddCard={async (columnId) => {
        const card = await data.createNewCard(columnId);
        if (card) {
          focus.focusedColumnIndex = data.columns.findIndex((c) => c.id === columnId);
          focus.focusedCardIndex = (data.cardsByColumn[columnId] ?? []).findIndex(
            (candidate) => candidate.id === card.id,
          );
          // Discarding it leaves focus on the column's new last card, if any.
          focus.rememberFocusBeforeNewCard(card.id, "card", null);
          await startCardEdit(card.id);
        }
      }}
      onRenameColumn={handleRenameColumn}
      {columnRename}
      onRenameDraftChange={(draft) => {
        if (columnRename) columnRename = { ...columnRename, draft };
      }}
      onDescriptionDraftChange={(descriptionDraft) => {
        if (columnRename) columnRename = { ...columnRename, descriptionDraft };
      }}
      onRenameFieldChange={(field) => {
        if (columnRename && columnRename.field !== field) columnRename = { ...columnRename, field };
      }}
      onCommitRename={commitColumnRename}
      onCancelRename={() => (columnRename = null)}
      onSaveCard={async (session, content, release, cursor) => {
        const saved = await data.saveCardEdit(session, content, release);
        if (saved && release) cursorMemory.remember(session.cardId, cursor, content);
        return saved;
      }}
      onCancelEdit={(session) => data.cancelCardEdit(session)}
      onStartEdit={(cardId) => {
        // A card being streamed by a Reporter is read-only (007).
        if (data.isStreaming(cardId)) return;
        void startCardEdit(cardId);
      }}
      onExitEdit={(session) => {
        if (editSession === session) {
          editSession = null;
          openEditor = null;
          focus.exitEdit();
        }
      }}
      onRegisterEditor={(session, editor) => {
        if (editSession === session) openEditor = editor;
      }}
      filteredCardIds={data.filteredCardIds}
      activeTag={data.activeTagFilter}
      onFocusColumn={(i) => focus.handleFocusColumn(i)}
      onFocusCard={(ci, cardi) => focus.handleFocusCard(ci, cardi)}
      onTagClick={(tagName) => data.filterByTag(tagName)}
      onTagSuggestions={(prefix) => data.getTagSuggestions(prefix)}
    />
  {/if}
</main>

{#if data.restoring}
  <div class="restoring" role="status">Restoring…</div>
{/if}

{#if focus.activePalette === "deck"}
  <DeckSwitcher
    currentDeck={data.currentDeck}
    decks={data.decks}
    columnCount={data.columns.length}
    cardCount={totalCardCount}
    onSelect={(deck) => actions.selectDeckFromPalette(deck.id)}
    onNew={() => {
      focus.closePalette();
      actions.createDeck();
    }}
    onRename={(deck) => {
      focus.closePalette();
      handleRenameDeck(deck);
    }}
    onDelete={(deck) => {
      focus.closePalette();
      handleDeleteDeck(deck);
    }}
    getMcpConfig={() => data.generateMcpConfig()}
    onLimitMcpColumns={() => {
      focus.closePalette();
      pickingMcpColumns = true;
    }}
    onClose={() => focus.closePalette()}
  />
{:else if focus.activePalette === "tag"}
  <TagPalette
    tags={data.deckTags}
    activeTag={data.activeTagFilter}
    onSelect={(tagName) => {
      focus.closePalette();
      data.filterByTag(tagName);
    }}
    onClose={() => focus.closePalette()}
  />
{:else if focus.activePalette === "trash"}
  <TrashPalette
    items={trashItems}
    onRestore={async (item) => {
      focus.closePalette();
      await data.restoreTrashItem(item);
    }}
    onClose={() => focus.closePalette()}
  />
{:else if focus.activePalette === "activity"}
  <ActivityPalette
    cardId={focus.activityCardId}
    load={(limit) => data.listActivity(focus.activityCardId, limit)}
    listReporters={() => data.listReporters()}
    boardLabel={(id) => data.boardLabel(id)}
    onRestore={(changeIds, confirmed) =>
      // Restoring may remove the focused column or card, also after the palette
      // was closed while it was running.
      data.restoreChanges(changeIds, confirmed).finally(() => focus.clampToCurrentDeck())}
    onClose={() => {
      focus.closePalette();
      focus.clampToCurrentDeck();
    }}
  />
{:else if focus.activePalette === "column"}
  <ColumnPalette
    columns={data.columns}
    cardsByColumn={data.cardsByColumn}
    focusedColumnIndex={focus.focusedColumnIndex}
    onSelect={(i) => actions.selectColumnFromPalette(i)}
    onNew={() => {
      focus.closePalette();
      data.createColumn();
    }}
    onRename={(column) => {
      focus.closePalette();
      handleRenameColumn(column);
      const index = data.columns.findIndex((c) => c.id === column.id);
      if (index !== -1) deckComponent?.scrollToColumn(index);
    }}
    onDelete={(column) => {
      focus.closePalette();
      handleDeleteColumn(column);
    }}
    onClose={() => focus.closePalette()}
  />
{:else if focus.focusMode === "command"}
  <CommandPalette
    mode={focus.previousFocusMode}
    onExecute={(action) => actions.executeCommand(action)}
    onClose={() => focus.closePalette()}
  />
{/if}

{#if renamingDeck}
  <RenameDialog
    title="Rename Deck"
    value={renamingDeck.name}
    onConfirm={(newName) => {
      data.renameDeck(renamingDeck!.id, newName);
      renamingDeck = null;
    }}
    onClose={() => (renamingDeck = null)}
  />
{/if}

{#if pickingMcpColumns}
  <McpColumnsDialog
    columns={data.columns}
    getMcpConfig={(columnIds) => data.generateMcpConfig(columnIds)}
    onClose={() => (pickingMcpColumns = false)}
  />
{/if}

{#if deletingColumn}
  <ConfirmDialog
    title="Delete Column"
    message={`Delete "${deletingColumn.name}"? All cards in this column will be soft-deleted. You can undo with "u".`}
    confirmLabel="Delete"
    onConfirm={async () => {
      const col = deletingColumn!;
      deletingColumn = null;
      if (await data.deleteColumn(col.id)) {
        focus.focusedColumnIndex = Math.min(
          focus.focusedColumnIndex,
          Math.max(0, data.columns.length - 1),
        );
        focus.scrollToFocusedColumn();
      }
    }}
    onClose={() => (deletingColumn = null)}
  />
{/if}

{#if deletingDeck}
  <ConfirmDialog
    title="Delete Deck"
    message={`Delete "${deletingDeck.name}"? All columns and cards in this deck will be permanently removed. This cannot be undone.`}
    confirmLabel="Delete"
    onConfirm={() => {
      data.deleteDeck(deletingDeck!.id);
      deletingDeck = null;
    }}
    onClose={() => (deletingDeck = null)}
  />
{/if}

{#if focus.showCheatsheet}
  <KeybindingCheatsheet
    mode={focus.focusMode === "command" ? focus.previousFocusMode : focus.focusMode}
    onStartTutorial={() => {
      focus.showCheatsheet = false;
      void openTutorial("manual");
    }}
    onClose={() => (focus.showCheatsheet = false)}
  />
{/if}

{#if focus.showSettings}
  <SettingsDialog
    settings={settingsStore.state}
    onUpdate={(key, value) => settingsStore.update(key, value)}
    onReset={() => settingsStore.reset()}
    onOpenKeybindings={() => {
      focus.showSettings = false;
      focus.showKeybindings = true;
    }}
    onOpenAbout={() => {
      focus.showSettings = false;
      focus.showAbout = true;
    }}
    onStartTutorial={() => {
      focus.showSettings = false;
      void openTutorial("manual");
    }}
    onClose={() => (focus.showSettings = false)}
  />
{/if}

{#if focus.showKeybindings}
  <KeybindingsDialog onClose={() => (focus.showKeybindings = false)} />
{/if}

{#if focus.showAbout}
  <AboutDialog onClose={() => (focus.showAbout = false)} />
{/if}

{#if focus.showReporters && data.currentDeck}
  <ReportersDialog
    currentDeckId={data.currentDeck.id}
    decks={data.decks}
    loadColumns={(deckId) => data.listDeckColumns(deckId)}
    listReporters={() => data.listReporters()}
    listRunning={() => data.listRunningReporters()}
    onAdd={(config) => data.addReporter(config)}
    onUpdate={(config) => data.updateReporter(config)}
    onRemove={(reporterId) => data.removeReporter(reporterId)}
    onStart={(reporterId) => data.startReporter(reporterId)}
    onStop={(reporterId) => data.stopReporter(reporterId)}
    onClose={() => (focus.showReporters = false)}
  />
{/if}

{#if Tutorial && tutorialEntry}
  <Tutorial
    bind:this={tutorialRef}
    entry={tutorialEntry}
    {data}
    {focus}
    onClose={() => (tutorialEntry = null)}
  />
{/if}

{#if showTouchNotice}
  <TouchNotice onClose={() => (showTouchNotice = false)} />
{/if}

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }

  .header {
    display: flex;
    align-items: center;
    gap: 1rem;
    padding: 0.75rem 1rem;
    background-color: var(--header-bg);
    border-bottom: 1px solid var(--header-border);
    flex-shrink: 0;
  }

  .header h1 {
    font-size: 1.25rem;
    font-weight: 600;
    color: var(--accent);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .header .header-spacer {
    margin-left: auto;
  }

  .header button {
    padding: 0.4rem 0.8rem;
    border: 1px solid var(--input-border);
    border-radius: 4px;
    background-color: var(--input-bg);
    color: var(--text);
    font-size: 0.875rem;
    cursor: pointer;
    transition:
      border-color 0.15s ease,
      background-color 0.15s ease;
  }

  .header button:focus {
    outline: none;
    border-color: var(--input-border-focus);
  }

  .header button:hover:not(:disabled) {
    background-color: var(--bg-tertiary);
  }

  .header button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* Appears only when a restore takes noticeably long. */
  .restoring {
    position: fixed;
    bottom: 1rem;
    left: 50%;
    transform: translateX(-50%);
    padding: 0.5rem 1rem;
    border: 1px solid var(--bg-tertiary);
    border-radius: 4px;
    background-color: var(--bg-secondary);
    color: var(--text);
    font-size: 0.875rem;
    animation: restoring-appear 0s 0.3s backwards;
  }

  @keyframes restoring-appear {
    from {
      visibility: hidden;
    }
  }

  .status {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: 1;
    gap: 1rem;
    color: var(--text-muted);
  }

  .status.error {
    color: var(--accent);
  }

  .status button {
    padding: 0.5rem 1rem;
    border: 1px solid var(--input-border);
    border-radius: 4px;
    background-color: var(--input-bg);
    color: var(--text);
    font-size: 0.875rem;
    cursor: pointer;
    transition: background-color 0.15s ease;
  }

  .status button:hover {
    background-color: var(--bg-tertiary);
  }

  .status-hint {
    font-size: 0.875rem;
  }

  .status-hint kbd {
    padding: 0.0625rem 0.375rem;
    background-color: var(--bg-primary);
    border: 1px solid var(--bg-tertiary);
    border-radius: 3px;
    font-family: inherit;
    font-size: 0.875rem;
  }
</style>
