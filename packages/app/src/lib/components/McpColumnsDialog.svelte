<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import type { Column } from "#lib/types.ts";

  interface Props {
    /** The open deck's columns. */
    columns: Column[];
    /** Build a config snippet limited to these columns; null when it fails. */
    getMcpConfig: (columnIds: string[]) => Promise<string | null>;
    onClose: () => void;
  }

  let { columns, getMcpConfig, onClose }: Props = $props();

  let dialogRef = $state<HTMLDialogElement | null>(null);
  let picked = $state<string[]>([]);
  let copied = $state(false);
  let error = $state<string | null>(null);
  let copying = false;
  let closed = false;
  let resetTimer: ReturnType<typeof setTimeout> | undefined;

  // Private columns are closed to every connection, so they can't be picked;
  // deriving from `columns` also drops one made private or deleted meanwhile.
  const selectedIds = $derived(
    columns.filter((c) => !c.private && picked.includes(c.id)).map((c) => c.id),
  );

  onMount(() => {
    dialogRef?.showModal();
    const first = dialogRef?.querySelector<HTMLElement>("input:enabled");
    (first ?? dialogRef?.querySelector<HTMLElement>(".btn-cancel"))?.focus();
  });

  onDestroy(() => {
    closed = true;
    clearTimeout(resetTimer);
  });

  function setPicked(id: string, on: boolean) {
    picked = on ? [...picked, id] : picked.filter((p) => p !== id);
    copied = false;
    error = null;
  }

  async function copy(event: SubmitEvent) {
    event.preventDefault();
    if (selectedIds.length === 0 || copying) return;
    copying = true;
    error = null;
    try {
      await copyLimitedTo(selectedIds);
    } finally {
      copying = false;
    }
  }

  async function copyLimitedTo(ids: string[]) {
    const isStale = () => ids.join() !== selectedIds.join();
    // Never fall back to a snippet without the limit the user asked for.
    const snippet = await getMcpConfig(ids);
    if (snippet === null) {
      error = "Couldn't generate the config. Nothing was copied.";
      return;
    }
    if (closed) return;
    if (isStale()) {
      error = "The selection changed. Nothing was copied.";
      return;
    }
    try {
      await navigator.clipboard.writeText(snippet);
    } catch {
      error = "Couldn't write to the clipboard. Nothing was copied.";
      return;
    }
    if (closed) return;
    if (isStale()) {
      error = "The selection changed. The clipboard has the previous one; copy again.";
      return;
    }
    copied = true;
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => (copied = false), 1500);
  }

  function handleBackdropClick(event: MouseEvent) {
    if (event.target === dialogRef) dialogRef?.close();
  }
</script>

<dialog
  bind:this={dialogRef}
  class="mcp-dialog"
  aria-label="Copy MCP config limited to columns"
  onclose={onClose}
  onclick={handleBackdropClick}
  onkeydown={(event) => event.stopPropagation()}
>
  <form class="mcp-panel" onsubmit={copy}>
    <h3 class="mcp-title">Copy MCP config limited to columns</h3>
    <p class="mcp-hint">
      The agent can write only to the columns you select, and cannot create new
      columns. It can still read every deck, except private columns.
    </p>
    <div class="mcp-columns" role="group" aria-label="Writable columns">
      {#each columns as column (column.id)}
        <label class="mcp-column" class:disabled={column.private}>
          <input
            type="checkbox"
            disabled={column.private}
            checked={selectedIds.includes(column.id)}
            onchange={(e) => setPicked(column.id, e.currentTarget.checked)}
          />
          <span>{column.name}{column.private ? " (private)" : ""}</span>
        </label>
      {:else}
        <p class="mcp-hint">This deck has no columns yet.</p>
      {/each}
    </div>
    {#if error}
      <p class="mcp-error" role="alert">{error}</p>
    {/if}
    <div class="mcp-actions">
      <button
        type="button"
        class="btn btn-cancel"
        onclick={() => dialogRef?.close()}>Close</button
      >
      <button
        type="submit"
        class="btn btn-confirm"
        disabled={selectedIds.length === 0}
        >{copied ? "Copied!" : "Copy config"}</button
      >
    </div>
  </form>
</dialog>

<style>
  .mcp-dialog {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    max-width: 100%;
    max-height: 100%;
    border: none;
    background: transparent;
    margin: 0;
    padding: 15vh 0 0;
    display: flex;
    justify-content: center;
  }

  .mcp-dialog::backdrop {
    background-color: rgba(0, 0, 0, 0.5);
  }

  .mcp-panel {
    width: 100%;
    max-width: 440px;
    max-height: 480px;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 1rem;
    align-self: flex-start;
    background-color: var(--bg-secondary);
    border: 1px solid var(--bg-tertiary);
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
  }

  .mcp-title {
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--text);
  }

  .mcp-hint {
    font-size: 0.875rem;
    color: var(--text-muted);
  }

  .mcp-columns {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    min-height: 0;
    overflow-y: auto;
    /* Room for the checkboxes' focus ring, which overflow would clip. */
    padding: 0.25rem;
  }

  .mcp-column {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.875rem;
    color: var(--text);
  }

  .mcp-column.disabled {
    color: var(--text-muted);
  }

  .mcp-error {
    font-size: 0.875rem;
    color: var(--accent);
  }

  .mcp-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
  }

  .btn {
    padding: 0.375rem 0.75rem;
    border: 1px solid var(--input-border);
    border-radius: 4px;
    font-size: 0.875rem;
    cursor: pointer;
    transition:
      background-color 0.15s ease,
      border-color 0.15s ease;
  }

  .btn-cancel {
    background-color: var(--input-bg);
    color: var(--text-muted);
  }

  .btn-cancel:hover {
    background-color: var(--bg-tertiary);
    color: var(--text);
  }

  .btn-confirm {
    background-color: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  .btn-confirm:hover:not(:disabled) {
    background-color: var(--accent-hover);
    border-color: var(--accent-hover);
  }

  .btn-confirm:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
