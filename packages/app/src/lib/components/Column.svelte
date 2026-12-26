<script lang="ts">
  import type { LinkHints } from "#lib/externalLinks.ts";
  import { MAX_COLUMN_DESCRIPTION_LENGTH, type Column, type Card, type EditEntry } from "#lib/types.ts";
  import type { EditSession } from "#lib/deckData.svelte.ts";
  import type { ColumnRenameField } from "#lib/columnRename.ts";
  import CardComponent from "./Card.svelte";
  import Icon from "./Icon.svelte";

  interface Props {
    column: Column;
    /** 1-based position in the Deck; shown as a `g n` jump hint for 1–9. */
    columnNumber?: number;
    cards: Card[];
    /** Whether this is the current column. */
    focused?: boolean;
    /** Board focus mode while this is the current column: `column` marks the
     * header strongly and expands the description; `card` leaves the accent
     * to the selected card. */
    focusMode?: "column" | "card";
    focusedCardIndex?: number;
    editingCardId?: string | null;
    editSession?: EditSession | null;
    editEntry?: EditEntry;
    filteredCardIds?: Set<string> | null;
    activeTag?: string | null;
    /** card_id → in-progress streamed text for cards receiving a Reporter
     * stream (007). Absent keys render normally. */
    streamingText?: Record<string, string>;
    /** card_id → content left by an external overwrite; a card still showing it
     * carries a mark. */
    rewrittenContent?: Record<string, string>;
    /** Numbered link hints shown on one card while picking a link to open. */
    linkHints?: LinkHints | null;
    onAddCard?: () => void;
    /** Double-clicking the header starts renaming the column. */
    onRenameColumn?: () => void;
    /** In-progress name while the header is being edited in place; `null`
     * when not editing. Like a card editor, it survives losing focus. */
    renameDraft?: string | null;
    /** In-progress description while the header is being edited in place. */
    descriptionDraft?: string;
    /** Input that takes focus on the next focus request. */
    renameField?: ColumnRenameField;
    /** Bumped on each rename request so the input takes focus again. */
    renameFocusRequest?: number;
    onRenameDraftChange?: (draft: string) => void;
    onDescriptionDraftChange?: (draft: string) => void;
    /** Reports which header input has focus, so a later request refocuses it. */
    onRenameFieldChange?: (field: ColumnRenameField) => void;
    onCommitRename?: () => void;
    onCancelRename?: () => void;
    onSaveCard?: (
      session: EditSession,
      content: string,
      release: boolean,
      cursor: number,
    ) => Promise<boolean>;
    onCancelEdit?: (session: EditSession) => Promise<boolean>;
    onStartEdit?: (cardId: string) => void;
    onExitEdit?: (session: EditSession) => void;
    onRegisterExit?: (
      session: EditSession,
      exit: (() => Promise<boolean>) | null,
    ) => void;
    onFocusColumn?: () => void;
    onFocusCard?: (cardIndex: number) => void;
    onTagClick?: (tagName: string) => void;
    onTagSuggestions?: (prefix: string) => Promise<{ name: string }[]>;
  }

  let {
    column,
    columnNumber,
    cards,
    focused = false,
    focusMode = "column",
    focusedCardIndex = -1,
    editingCardId = null,
    editSession = null,
    editEntry = "start",
    filteredCardIds = null,
    activeTag = null,
    streamingText = {},
    rewrittenContent = {},
    linkHints = null,
    onAddCard,
    onRenameColumn,
    renameDraft = null,
    descriptionDraft = "",
    renameField = "name",
    renameFocusRequest = 0,
    onRenameDraftChange,
    onDescriptionDraftChange,
    onRenameFieldChange,
    onCommitRename,
    onCancelRename,
    onSaveCard,
    onCancelEdit,
    onStartEdit,
    onExitEdit,
    onRegisterExit,
    onFocusColumn,
    onFocusCard,
    onTagClick,
    onTagSuggestions,
  }: Props = $props();

  function handleColumnClick(e: MouseEvent) {
    // Only handle clicks directly on the column or header, not on cards
    const target = e.target as HTMLElement;
    if (target.closest(".cards")) return;
    onFocusColumn?.();
  }

  function handleColumnDblClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (!target.closest(".column-header") || target.closest("button, input")) return;
    onRenameColumn?.();
  }

  const columnFocused = $derived(focused && focusMode === "column");

  let renameInput = $state<HTMLInputElement | null>(null);
  let descriptionInput = $state<HTMLInputElement | null>(null);
  const selectedInputs = new WeakSet<HTMLInputElement>();

  function inputFor(field: ColumnRenameField) {
    return field === "name" ? renameInput : descriptionInput;
  }

  function focusAndSelectOnce(input: HTMLInputElement) {
    input.focus();
    if (!selectedInputs.has(input)) {
      input.select();
      selectedInputs.add(input);
    }
  }

  // Select an input's whole text the first time it takes focus; later requests
  // (e.g. `r` after clicking away) only refocus, keeping the caret where it was.
  $effect(() => {
    void renameFocusRequest;
    const input = inputFor(renameField);
    if (input) focusAndSelectOnce(input);
  });

  // Native `maxlength` counts UTF-16 units, which would halve the limit for
  // emoji; count code points like the core does. Like `maxlength`, only an
  // insertion is cut: the excess comes off the text just typed or pasted
  // (before the caret), and deleting from a longer stored description is left
  // alone. The length is not updated during an IME composition, so the whole
  // composed text counts as added when it ends.
  let lastDescriptionLength = 0;

  $effect(() => {
    if (descriptionInput) lastDescriptionLength = [...descriptionInput.value].length;
  });

  function limitDescription(input: HTMLInputElement) {
    const length = [...input.value].length;
    const excess = Math.min(
      length - lastDescriptionLength,
      length - MAX_COLUMN_DESCRIPTION_LENGTH,
    );
    if (excess > 0) {
      const caret = input.selectionStart ?? input.value.length;
      const before = [...input.value.slice(0, caret)];
      const head = before.slice(0, Math.max(0, before.length - excess)).join("");
      input.value = head + input.value.slice(caret);
      input.setSelectionRange(head.length, head.length);
    }
    lastDescriptionLength = [...input.value].length;
  }

  function handleDescriptionInput(e: Event & { currentTarget: HTMLInputElement }) {
    // Leave an IME composition alone; the limit applies when it ends.
    if (!(e instanceof InputEvent && e.isComposing)) limitDescription(e.currentTarget);
    onDescriptionDraftChange?.(e.currentTarget.value);
  }

  function handleDescriptionCompositionEnd(e: CompositionEvent & { currentTarget: HTMLInputElement }) {
    limitDescription(e.currentTarget);
    onDescriptionDraftChange?.(e.currentTarget.value);
  }

  function handleRenameKeydown(e: KeyboardEvent) {
    // Enter that confirms an IME composition must not commit the rename.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Tab") {
      // The two inputs form a closed loop, so Tab never leaves the header.
      e.preventDefault();
      e.stopPropagation();
      const next = inputFor(e.currentTarget === renameInput ? "description" : "name");
      if (next) focusAndSelectOnce(next);
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      onCommitRename?.();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancelRename?.();
    }
  }

  let cardRefs: HTMLDivElement[] = [];

  // Scroll to focused card when focusedCardIndex changes
  $effect(() => {
    if (focusedCardIndex >= 0 && cardRefs[focusedCardIndex]) {
      cardRefs[focusedCardIndex].scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  });
</script>

<div class="column" class:focused data-column-id={column.id} role="button" tabindex="-1" onclick={handleColumnClick} ondblclick={handleColumnDblClick} onkeydown={() => {}}>
  <div class="column-header" class:focused={columnFocused} class:current={focused && !columnFocused}>
    <span class="column-title">
      {#if columnNumber !== undefined && columnNumber >= 1 && columnNumber <= 9}
        <kbd class="column-number" title="g {columnNumber}: Focus this column">{columnNumber}</kbd>
      {/if}
      <span class="column-text">
        {#if renameDraft !== null}
          <input
            bind:this={renameInput}
            class="column-name-input"
            type="text"
            value={renameDraft}
            aria-label="Column name"
            spellcheck="false"
            autocomplete="off"
            oninput={(e) => onRenameDraftChange?.(e.currentTarget.value)}
            onfocus={() => onRenameFieldChange?.("name")}
            onkeydown={handleRenameKeydown}
          />
          <input
            bind:this={descriptionInput}
            class="column-description-input"
            type="text"
            value={descriptionDraft}
            placeholder="Description: what goes in this column"
            aria-label="Column description"
            spellcheck="false"
            autocomplete="off"
            oninput={handleDescriptionInput}
            oncompositionend={handleDescriptionCompositionEnd}
            onfocus={() => onRenameFieldChange?.("description")}
            onkeydown={handleRenameKeydown}
          />
        {:else}
          <span class="column-name">{column.name}</span>
          {#if column.description}
            <span class="column-description" class:expanded={columnFocused} title={column.description}
              >{column.description}</span
            >
          {/if}
        {/if}
      </span>
    </span>
    {#if onAddCard}
      <button
        class="add-card"
        onclick={onAddCard}
        aria-label="Add card to {column.name}"
      >
        <Icon name="plus" />
      </button>
    {/if}
  </div>

  <div class="cards">
    {#each cards as card, index (card.id)}
      <div bind:this={cardRefs[index]}>
        <CardComponent
          {card}
          focused={index === focusedCardIndex}
          editing={editingCardId === card.id}
          editSession={editSession?.cardId === card.id ? editSession : null}
          {editEntry}
          dimmed={filteredCardIds !== null && !filteredCardIds.has(card.id)}
          streamingText={streamingText[card.id] ?? null}
          rewritten={rewrittenContent[card.id] === card.content}
          linkHints={linkHints?.cardId === card.id ? linkHints : null}
          {activeTag}
          onSave={onSaveCard}
          {onCancelEdit}
          onStartEdit={() => onStartEdit?.(card.id)}
          {onExitEdit}
          {onRegisterExit}
          onFocusCard={onFocusCard ? () => onFocusCard(index) : undefined}
          {onTagClick}
          {onTagSuggestions}
        />
      </div>
    {/each}
  </div>
</div>

<style>
  .column {
    display: flex;
    flex-direction: column;
    min-width: 20rem;
    max-width: 20rem;
    height: 100%;
    background-color: var(--column-bg, #16213e);
    border-radius: 4px;
    overflow: hidden;
    flex-shrink: 0;
    outline: none;
  }

  .column-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    padding: 0.75rem;
    padding-left: calc(0.75rem + 4px);
    background-color: var(--column-header-bg, #0f3460);
    font-weight: 500;
    cursor: pointer;
    -webkit-user-select: none;
    user-select: none;
    transition: background-color 0.15s ease, box-shadow 0.15s ease;
  }

  /* Column focus: the header carries the accent. */
  .column-header.focused {
    background-color: var(--column-header-bg-focus, #1a4a7a);
    box-shadow: inset 4px 0 0 var(--accent, #e94560);
  }

  /* Card focus: the selected card carries the accent; the header only marks
   * the column it is in. */
  .column-header.current {
    background-color: var(--column-header-bg-focus, #1a4a7a);
  }

  .column-title {
    flex: 1;
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    min-width: 0;
  }

  .column-number {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: 1px solid var(--bg-tertiary);
    border-radius: 3px;
    background-color: var(--bg-primary);
    color: var(--text-muted);
    font-family: monospace;
    font-size: 0.875rem;
    line-height: 1.4;
    text-align: center;
  }

  .column-header.focused .column-number {
    color: var(--accent, #e94560);
  }

  .column-text {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    min-width: 0;
  }

  .column-name {
    font-size: 0.875rem;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .column-description {
    color: var(--text-muted);
    font-size: 0.75rem;
    font-weight: normal;
    line-height: 1.4;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .column-description.expanded {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .column-name-input,
  .column-description-input {
    min-width: 0;
    box-sizing: border-box;
    height: 1.5rem;
    margin-right: 0.5rem;
    padding: 0 0.25rem;
    border: 1px solid var(--accent, #e94560);
    border-radius: 3px;
    background-color: var(--bg-primary);
    color: var(--text, #eee);
    font: inherit;
    font-size: 0.875rem;
    outline: none;
    /* The header disables selection; editing needs it back. */
    -webkit-user-select: text;
    user-select: text;
  }

  .column-description-input {
    font-size: 0.75rem;
    font-weight: normal;
  }

  .column-name-input:not(:focus),
  .column-description-input:not(:focus) {
    border-color: var(--bg-tertiary);
  }

  .add-card {
    width: 24px;
    height: 24px;
    padding: 0;
    border: none;
    border-radius: 4px;
    background-color: var(--card-bg, #1a1a2e);
    color: var(--text, #eee);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    transition: background-color 0.15s ease;
  }

  .add-card:hover {
    background-color: var(--accent, #e94560);
  }

  .cards {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    padding: 0.5rem;
    flex: 1;
    overflow-y: auto;
  }
</style>
