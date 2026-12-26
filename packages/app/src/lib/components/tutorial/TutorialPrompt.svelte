<script lang="ts">
  import { onMount } from "svelte";
  import { swallowRepeats } from "#lib/tutorial/heldKey.ts";

  interface Props {
    title: string;
    message: string;
    primaryLabel: string;
    secondaryLabel: string;
    onPrimary: () => void;
    onSecondary: () => void;
    /** Escape. */
    onDismiss: () => void;
  }

  let {
    title,
    message,
    primaryLabel,
    secondaryLabel,
    onPrimary,
    onSecondary,
    onDismiss,
  }: Props = $props();

  let dialogRef = $state<HTMLDialogElement | null>(null);
  let primaryRef = $state<HTMLButtonElement | null>(null);

  onMount(() => {
    dialogRef?.showModal();
    primaryRef?.focus();
  });
</script>

<dialog
  bind:this={dialogRef}
  class="tutorial-prompt"
  aria-labelledby="tutorial-prompt-title"
  aria-describedby="tutorial-prompt-message"
  onclose={onDismiss}
  onkeydown={(event) => {
    event.stopPropagation();
    swallowRepeats(event);
  }}
>
  <div class="prompt-panel">
    <h2 id="tutorial-prompt-title">{title}</h2>
    <p id="tutorial-prompt-message">{message}</p>
    <div class="prompt-actions">
      <button type="button" onclick={onSecondary}>{secondaryLabel}</button>
      <button bind:this={primaryRef} type="button" class="primary" onclick={onPrimary}
        >{primaryLabel}</button
      >
    </div>
  </div>
</dialog>

<style>
  .tutorial-prompt {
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

  .tutorial-prompt::backdrop {
    background-color: rgba(0, 0, 0, 0.5);
  }

  .prompt-panel {
    width: 90vw;
    max-width: 420px;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 1.25rem;
    background-color: var(--bg-secondary);
    border: 1px solid var(--bg-tertiary);
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
    color: var(--text);
  }

  .prompt-panel h2 {
    font-size: 1rem;
    font-weight: 600;
  }

  .prompt-panel p {
    font-size: 0.875rem;
    line-height: 1.5;
  }

  .prompt-actions {
    display: flex;
    justify-content: flex-end;
    gap: 0.5rem;
    margin-top: 0.25rem;
  }

  button {
    padding: 0.375rem 0.75rem;
    border: 1px solid var(--input-border);
    border-radius: 4px;
    background-color: var(--input-bg);
    color: var(--text);
    font-size: 0.875rem;
    cursor: pointer;
  }

  button:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }

  .primary {
    background-color: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }
</style>
