<script lang="ts" module>
  import type { IconName } from "./Icon.svelte";

  export interface PaletteItem {
    id: string;
    label: string;
    shortcut?: string;
    current?: boolean;
    /** Optional group heading shown above the first item of a run. */
    section?: string;
    /** Destructive styling (e.g. delete). */
    danger?: boolean;
    /** Optional leading icon (e.g. for action items). */
    icon?: IconName;
  }
</script>

<script lang="ts" generics="T extends PaletteItem">
  import { onMount, type Snippet } from "svelte";
  import Icon from "./Icon.svelte";

  interface Props {
    items: T[];
    placeholder: string;
    emptyMessage?: string;
    onSelect: (item: T) => void;
    onClose: () => void;
    renderItem?: Snippet<[T]>;
    /** Non-navigable content rendered between the input and the list. */
    header?: Snippet;
    /** Accessible name of the dialog. */
    label?: string;
    /** Shown instead of `emptyMessage`. */
    empty?: Snippet;
    /** Pane beside the list about the selected item; widens the palette. A click
     * on a row then only selects it, and PageUp / PageDown scroll the pane. */
    detail?: Snippet<[T]>;
    /** Change it when the pane shows something new about the same item, so that
     * the pane scrolls back to the top. */
    detailVersion?: unknown;
  }

  let {
    items,
    placeholder,
    emptyMessage = "No matching items",
    onSelect,
    onClose,
    renderItem,
    header,
    label = "Palette",
    empty,
    detail,
    detailVersion,
  }: Props = $props();

  let query = $state("");
  let selectedIndex = $state(0);
  let inputRef = $state<HTMLInputElement | null>(null);
  let dialogRef = $state<HTMLDialogElement | null>(null);
  let listRef = $state<HTMLUListElement | null>(null);
  let detailRef = $state<HTMLDivElement | null>(null);

  let filteredItems = $derived.by(() => {
    const lower = query.trim().toLowerCase();
    if (!lower) return items;
    return items.filter((item) => item.label.toLowerCase().includes(lower));
  });

  let selectedItem = $derived(filteredItems[selectedIndex]);

  onMount(() => {
    dialogRef?.showModal();
    inputRef?.focus();
  });

  $effect(() => {
    query;
    selectedIndex = 0;
  });

  $effect(() => {
    const el = listRef?.querySelector(`[data-index="${selectedIndex}"]`);
    (el as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
  });

  // New content starts at the top: a question at its beginning must not be
  // answered while it is scrolled out of view.
  $effect(() => {
    void selectedItem?.id;
    void detailVersion;
    if (detailRef) detailRef.scrollTop = 0;
  });

  /** Return the keyboard to the palette, e.g. before a clicked button goes away. */
  export function focusInput() {
    inputRef?.focus();
  }

  function scrollDetail(direction: 1 | -1) {
    if (detailRef) detailRef.scrollTop += direction * detailRef.clientHeight * 0.8;
  }

  function handleKeydown(event: KeyboardEvent) {
    event.stopPropagation();
    // Enter that confirms an IME composition must not run the selected item.
    if (event.isComposing || event.keyCode === 229) return;

    switch (event.key) {
      case "Escape":
        return;
      case "ArrowDown":
        event.preventDefault();
        if (filteredItems.length > 0) {
          selectedIndex = Math.min(selectedIndex + 1, filteredItems.length - 1);
        }
        break;
      case "ArrowUp":
        event.preventDefault();
        if (filteredItems.length > 0) {
          selectedIndex = Math.max(selectedIndex - 1, 0);
        }
        break;
      case "PageDown":
      case "PageUp":
        if (!detail) break;
        event.preventDefault();
        scrollDetail(event.key === "PageDown" ? 1 : -1);
        break;
      case "Enter":
        // A focused button (e.g. a copy action in the footer) handles its own Enter.
        if (event.target instanceof HTMLButtonElement) return;
        // With nothing to run, Enter is left to a focused link in `empty`.
        if (!selectedItem) break;
        event.preventDefault();
        // Holding the key must not run a second item, or confirm a prompt the
        // first press brought up.
        if (!event.repeat) onSelect(selectedItem);
        break;
    }
  }

  function handleBackdropClick(event: MouseEvent) {
    if (event.target === dialogRef) {
      dialogRef?.close();
    }
  }
</script>

<dialog
  bind:this={dialogRef}
  class="palette-dialog"
  aria-label={label}
  onclose={onClose}
  onclick={handleBackdropClick}
  onkeydown={handleKeydown}
>
  <div class="palette-panel" class:wide={detail}>
    <input
      bind:this={inputRef}
      bind:value={query}
      class="palette-input"
      type="text"
      {placeholder}
      spellcheck="false"
      autocomplete="off"
    />
    {#if header}
      {@render header()}
    {/if}
    {#if filteredItems.length > 0}
      <div class="palette-body">
        <ul bind:this={listRef} class="palette-list" role="listbox">
          {#each filteredItems as item, index (item.id)}
            {#if item.section && item.section !== filteredItems[index - 1]?.section}
              <li class="palette-section" aria-hidden="true">{item.section}</li>
            {/if}
            <li
              class="palette-item"
              class:selected={index === selectedIndex}
              data-index={index}
              role="option"
              aria-selected={index === selectedIndex}
            >
              <button
                type="button"
                class="palette-item-button"
                class:danger={item.danger}
                tabindex="-1"
                onclick={() => {
                  if (!detail) return onSelect(item);
                  selectedIndex = index;
                  // Enter is meant for the selected item, not for this button.
                  focusInput();
                }}
                onmouseenter={() => {
                  // With a pane, crossing other rows on the way to it keeps the selection.
                  if (!detail) selectedIndex = index;
                }}
              >
                {#if renderItem}
                  {@render renderItem(item)}
                {:else}
                  <span class="palette-label-group">
                    {#if item.icon}
                      <Icon name={item.icon} class="palette-icon" />
                    {/if}
                    <span class="palette-label" class:current={item.current}
                      >{item.label}</span
                    >
                  </span>
                  {#if item.shortcut}
                    <kbd class="palette-shortcut">{item.shortcut}</kbd>
                  {/if}
                {/if}
              </button>
            </li>
          {/each}
        </ul>
        {#if detail && selectedItem}
          <div bind:this={detailRef} class="palette-detail">
            {@render detail(selectedItem)}
          </div>
        {/if}
      </div>
    {:else if empty}
      <div class="palette-empty">{@render empty()}</div>
    {:else}
      <div class="palette-empty">{emptyMessage}</div>
    {/if}
  </div>
</dialog>

<style>
  .palette-dialog {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    max-width: 100%;
    max-height: 100%;
    border: none;
    background: transparent;
    padding: 0;
    margin: 0;
    display: flex;
    justify-content: center;
    padding-top: 15vh;
  }

  .palette-dialog::backdrop {
    background-color: rgba(0, 0, 0, 0.5);
  }

  .palette-panel {
    width: 100%;
    max-width: 500px;
    max-height: 480px;
    display: flex;
    flex-direction: column;
    background-color: var(--bg-secondary);
    border: 1px solid var(--bg-tertiary);
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
    overflow: hidden;
    align-self: flex-start;
  }

  .palette-panel.wide {
    max-width: min(1100px, calc(100vw - 2rem));
    max-height: 70vh;
  }

  .palette-body {
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .palette-input {
    padding: 0.75rem 1rem;
    border: none;
    border-bottom: 1px solid var(--bg-tertiary);
    background-color: var(--input-bg);
    color: var(--text);
    font-size: 0.9375rem;
    outline: none;
  }

  .palette-input::placeholder {
    color: var(--text-muted);
  }

  .palette-list {
    list-style: none;
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    padding: 0.25rem 0;
  }

  /* Fixed, so that the palette does not resize with the selected item. */
  .wide .palette-body {
    flex: 0 1 55vh;
  }

  .wide .palette-list {
    flex: 0 0 45%;
  }

  .palette-detail {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    padding: 0.75rem 1rem;
    border-left: 1px solid var(--bg-tertiary);
  }

  @media (max-width: 700px) {
    .wide .palette-body {
      flex-direction: column;
    }

    .wide .palette-detail {
      border-left: none;
      border-top: 1px solid var(--bg-tertiary);
    }
  }

  .palette-section {
    padding: 0.5rem 1rem 0.25rem;
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--text-muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .palette-item {
    padding: 0;
  }

  .palette-item.selected {
    background-color: var(--bg-tertiary);
  }

  .palette-item-button {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    padding: 0.5rem 1rem;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 0.1s ease;
  }

  .palette-item-button:focus {
    outline: none;
  }

  .palette-label-group {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-width: 0;
  }

  .palette-label {
    color: var(--text);
    font-size: 0.875rem;
  }

  .palette-label.current {
    color: var(--accent);
  }

  .palette-item-button.danger .palette-label {
    color: var(--accent);
  }

  .palette-item-button :global(.palette-icon) {
    color: var(--text-muted);
  }

  .palette-item-button.danger :global(.palette-icon) {
    color: var(--accent);
  }

  .palette-shortcut {
    color: var(--text-muted);
    font-size: 0.875rem;
    font-family: inherit;
    padding: 0.125rem 0.5rem;
    background-color: var(--bg-primary);
    border: 1px solid var(--bg-tertiary);
    border-radius: 3px;
  }

  .palette-empty {
    padding: 1rem;
    text-align: center;
    color: var(--text-muted);
    font-size: 0.875rem;
  }
</style>
