<script lang="ts">
  import { onMount } from "svelte";
  import { isTauri } from "#lib/db/index.ts";
  import {
    describeBinding,
    type FocusMode,
    formatBinding,
    getKeybindingsForMode,
    isBrowserReserved,
    type KeyBinding,
    NATIVE_SHORTCUTS,
  } from "#lib/keybindings.ts";

  interface Props {
    mode: FocusMode;
    onStartTutorial: () => void;
    onClose: () => void;
  }

  let { mode, onStartTutorial, onClose }: Props = $props();
  let dialogRef = $state<HTMLDialogElement | null>(null);
  let bodyRef = $state<HTMLDivElement | null>(null);

  // In a browser, keys the browser keeps for itself are dimmed and listed
  // after the alternatives that do work there.
  const browser = !isTauri();
  type Key = Pick<KeyBinding, "sequence" | "ctrlOnly">;
  const desktopOnly = (key: Key) => browser && isBrowserReserved(key.sequence);

  let groupedBindings = $derived.by(() => {
    const bindings = getKeybindingsForMode(mode);
    const groups: { keys: Key[]; description: string }[] = [];
    const actionIndex = new Map<string, number>();

    for (const b of bindings) {
      const existing = actionIndex.get(b.action);
      if (existing !== undefined) {
        groups[existing].keys.push(b);
      } else {
        actionIndex.set(b.action, groups.length);
        groups.push({ keys: [b], description: b.description });
      }
    }
    for (const s of NATIVE_SHORTCUTS) {
      if (s.modes.includes(mode)) {
        groups.push({ keys: [s], description: s.description });
      }
    }
    if (browser) {
      for (const group of groups) {
        group.keys.sort(
          (a, b) => Number(desktopOnly(a)) - Number(desktopOnly(b)),
        );
      }
    }
    return groups;
  });

  onMount(() => {
    dialogRef?.showModal();
    // Not the footer button: arrow keys scroll the list, and Enter does nothing.
    bodyRef?.focus();
  });

  function handleBackdropClick(event: MouseEvent) {
    if (event.target === dialogRef) {
      dialogRef?.close();
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    event.stopPropagation();
  }

  let modeLabel = $derived(
    mode === "column" ? "Column" : mode === "card" ? "Card" : mode
  );
</script>

<dialog
  bind:this={dialogRef}
  class="cheatsheet-dialog"
  aria-label="Keyboard shortcuts — {modeLabel} mode"
  onclose={onClose}
  onclick={handleBackdropClick}
  onkeydown={handleKeydown}
>
  <div class="cheatsheet-panel">
    <div class="cheatsheet-header">
      <h2>Keyboard Shortcuts — {modeLabel} Mode</h2>
      <div class="cheatsheet-hints">
        {#if browser}
          <span class="cheatsheet-hint"
            ><kbd class="unavailable">Key</kbd> Desktop only</span
          >
        {/if}
        <span class="cheatsheet-hint">Press <kbd>Esc</kbd> to close</span>
      </div>
    </div>
    <div bind:this={bodyRef} class="cheatsheet-body" tabindex="-1">
      <dl class="cheatsheet-list">
        {#each groupedBindings as group, index (index)}
          <div class="cheatsheet-item">
            <dt>
              {#each group.keys as key, i}
                {#if i > 0}<span class="separator"> / </span>{/if}
                {#if desktopOnly(key)}
                  <kbd class="unavailable" title="{describeBinding(key)} — Desktop only"
                    >{formatBinding(key)}</kbd
                  >
                {:else}
                  <kbd title={describeBinding(key)}>{formatBinding(key)}</kbd>
                {/if}
              {/each}
            </dt>
            <dd>{group.description}</dd>
          </div>
        {/each}
      </dl>
    </div>
    <footer class="cheatsheet-footer">
      <button type="button" onclick={onStartTutorial}>Take the tutorial</button>
    </footer>
  </div>
</dialog>

<style>
  .cheatsheet-dialog {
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
    align-items: center;
  }

  .cheatsheet-dialog::backdrop {
    background-color: rgba(0, 0, 0, 0.5);
  }

  .cheatsheet-panel {
    width: 90vw;
    max-width: 900px;
    max-height: 80vh;
    display: flex;
    flex-direction: column;
    background-color: var(--bg-secondary);
    border: 1px solid var(--bg-tertiary);
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
    overflow: hidden;
  }

  .cheatsheet-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0.75rem 1rem;
    border-bottom: 1px solid var(--bg-tertiary);
  }

  .cheatsheet-header h2 {
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--text);
  }

  .cheatsheet-hint {
    font-size: 0.875rem;
    color: var(--text-muted);
  }

  .cheatsheet-hint kbd {
    padding: 0.0625rem 0.375rem;
    background-color: var(--bg-primary);
    border: 1px solid var(--bg-tertiary);
    border-radius: 3px;
    font-family: inherit;
    font-size: 0.875rem;
  }

  .cheatsheet-body {
    overflow-y: auto;
    padding: 0.5rem 1rem;
    outline: none;
  }

  .cheatsheet-footer {
    padding: 0.5rem 1rem;
    border-top: 1px solid var(--bg-tertiary);
    text-align: right;
  }

  .cheatsheet-footer button {
    border: none;
    background: none;
    color: var(--text);
    font-size: 0.875rem;
    text-decoration: underline;
    cursor: pointer;
  }

  .cheatsheet-hints {
    display: flex;
    align-items: center;
    gap: 1rem;
  }

  /* Keys the browser keeps for itself (see the header legend). */
  .unavailable {
    opacity: 0.45;
  }

  .cheatsheet-list {
    columns: 2 250px;
    column-gap: 0;
  }

  .cheatsheet-item {
    break-inside: avoid;
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    padding: 0.25rem 0.375rem;
    border-bottom: 1px solid var(--bg-tertiary);
  }

  /* The minimum width keeps descriptions aligned; a longer key list (e.g. a
     custom binding) widens its own row instead of running into the text. */
  .cheatsheet-item dt {
    flex-shrink: 0;
    min-width: 10rem;
    text-align: right;
    white-space: nowrap;
  }

  .cheatsheet-item dd {
    font-size: 0.875rem;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .cheatsheet-list kbd {
    display: inline-block;
    min-width: 1.5rem;
    padding: 0.125rem 0.5rem;
    background-color: var(--bg-primary);
    border: 1px solid var(--bg-tertiary);
    border-radius: 3px;
    font-family: inherit;
    font-size: 0.875rem;
    text-align: center;
    color: var(--accent);
  }

  .separator {
    color: var(--text-muted);
    font-size: 0.875rem;
  }
</style>
