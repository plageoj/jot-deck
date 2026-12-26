<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
  import type { DeckData } from "#lib/deckData.svelte.ts";
  import type { FocusManager } from "#lib/focusManager.svelte.ts";
  import { formatBinding } from "#lib/keybindings.ts";
  import { settingsStore } from "#lib/settings.svelte.ts";
  import { takeBoardSnapshot } from "#lib/tutorial/boardSnapshot.ts";
  import { swallowRepeats } from "#lib/tutorial/heldKey.ts";
  import { measureTarget, placeCoachmark, type Box } from "#lib/tutorial/layout.ts";
  import { describeStep, TUTORIAL_STEPS, type KeyRef } from "#lib/tutorial/steps.ts";
  import { TutorialSession } from "#lib/tutorial/tutorialSession.svelte.ts";

  interface Props {
    data: DeckData;
    focus: FocusManager;
    startStep: number;
    onStepChange: (step: number) => void;
    onFinish: () => void;
    onExit: () => void;
  }

  const INPUT_EVENTS = ["keydown", "click"] as const;

  let { data, focus, startStep, onStepChange, onFinish, onExit }: Props = $props();

  const session = new TutorialSession({
    startStep: untrack(() => startStep),
    cardContent: (id) => data.findCardContent(id),
    onStepChange: (step) => onStepChange(step),
    onFinish: () => {
      returnToBoard();
      onFinish();
    },
  });

  let coachmark = $state<HTMLDivElement | null>(null);
  let primaryButton = $state<HTMLButtonElement | null>(null);
  let confirmingExit = $state(false);
  // Which of the two owns the keys is simply where DOM focus is: inside the
  // coachmark its handler takes them; anywhere else they reach the board as if
  // the tutorial were not there.
  let hasFocus = $state(false);

  // ---- What the step says -------------------------------------------------

  // Holds the last settled board while a palette is open or a deck is loading.
  let board = $state.raw(
    untrack(() => takeBoardSnapshot(data, focus)) ?? {
      deckId: null,
      mode: "column" as const,
      columnIds: [],
      columnId: null,
      cardIds: [],
      cardId: null,
      editingCardId: null,
      deckHasCards: false,
      revision: null,
    },
  );

  $effect(() => {
    const snapshot = takeBoardSnapshot(data, focus);
    // Read here so that a deletion by any means re-runs this.
    if (session.practiceCardId) data.findCardContent(session.practiceCardId);
    if (!snapshot) return;
    untrack(() => {
      board = snapshot;
      session.observe(snapshot);
    });
  });

  const view = $derived(
    describeStep(session.stepId, board, {
      practiceCardId: session.practiceCardId,
      practiceCardPresent:
        session.practiceCardId !== null && data.findCardContent(session.practiceCardId) !== null,
      practiceCardDeleted: session.practiceCardDeleted,
      practiceColumnId: session.practiceColumnId,
      exerciseDone: session.exerciseDone,
      vim: settingsStore.state.vimEnabled,
    }),
  );

  /** Primary button moves on without having skipped anything. */
  const canContinue = $derived(!session.handsOn || session.exerciseDone);
  const primaryLabel = $derived(
    session.isLast ? "Finish" : canContinue ? "Next" : "Skip step",
  );

  function keyLabel(key: KeyRef): string | null {
    if ("typed" in key) return key.typed;
    if ("sequence" in key) return formatBinding(key);
    // A user may bind an action to different keys in column and card focus.
    const modes = key.modes ?? (board.mode === "edit" ? undefined : [board.mode]);
    return settingsStore.shortcutLabel(key.action, modes);
  }

  const hints = $derived(
    view.hints
      .map(({ keys, label, fallback }) => ({
        keys: keys.map(keyLabel).filter((key) => key !== null),
        label,
        fallback,
      }))
      .filter(({ keys, fallback }) => keys.length > 0 || fallback),
  );

  // ---- Focus --------------------------------------------------------------

  export function focusControls() {
    primaryButton?.focus({ preventScroll: true });
  }

  function openEditor(): HTMLElement | null {
    return document.querySelector<HTMLElement>(".card-editor .cm-content");
  }

  /** Give the keys back to the board, or to the card editor if one is open. */
  function returnToBoard() {
    const editor = openEditor();
    if (editor) editor.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }

  function selectPracticeCard() {
    const id = session.practiceCardId;
    if (!id || focus.focusMode === "edit" || focus.focusMode === "command") return;
    for (const [columnIndex, column] of data.columns.entries()) {
      const cardIndex = (data.cardsByColumn[column.id] ?? []).findIndex((c) => c.id === id);
      if (cardIndex === -1) continue;
      focus.handleFocusCard(columnIndex, cardIndex);
      focus.scrollToFocusedColumn();
      return;
    }
  }

  // Entering a step: a step to read takes the keys, a hands-on step leaves them
  // to the board.
  let enteredIndex = -1;
  $effect(() => {
    const index = session.index;
    if (index === enteredIndex) return;
    enteredIndex = index;
    untrack(() => {
      if (!session.handsOn) {
        void tick().then(focusControls);
        return;
      }
      // The previous exercise left focus on a column, where the delete key
      // would delete the whole column.
      if (session.stepId === "deleteRestore") selectPracticeCard();
      // An open editor lost its focus to the prompt before the tutorial, and
      // the board ignores keys while it is open.
      if (hasFocus || openEditor()) returnToBoard();
    });
  });

  function requestExit() {
    // Nothing is left to come back to on the last step.
    if (session.isLast) session.next();
    else confirmingExit = true;
  }

  function cancelExit() {
    if (!confirmingExit) return;
    confirmingExit = false;
    if (session.handsOn) returnToBoard();
    else void tick().then(focusControls);
  }

  function exit() {
    confirmingExit = false;
    returnToBoard();
    onExit();
  }

  function buttons(): HTMLButtonElement[] {
    return [...(coachmark?.querySelectorAll("button") ?? [])];
  }

  /** Keys while the coachmark has focus. None of them reach the board. */
  function handleControlKey(event: KeyboardEvent) {
    event.stopPropagation();
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    switch (event.key) {
      case "Escape":
        event.preventDefault();
        requestExit();
        break;
      case "Backspace":
      case "ArrowLeft":
        event.preventDefault();
        if (session.index > 0) {
          session.back();
          // Stay at the controls, so pressing it again goes back further.
          void tick().then(focusControls);
        }
        break;
      case "Tab":
        handleControlTab(event);
        break;
      case "Enter":
      case " ":
        // The focused button handles it natively. A key held since before the
        // coachmark took focus must not run through the steps.
        if (event.repeat) event.preventDefault();
        break;
    }
  }

  /** Sees keys first, wherever they go: a button may close the UI it is in. */
  function handleOwnKey(event: KeyboardEvent) {
    if (confirmingExit || coachmark?.contains(document.activeElement)) swallowRepeats(event);
  }

  /** Like keys, a paste does not reach the board from the controls. */
  function handlePaste(event: ClipboardEvent) {
    if (coachmark?.contains(document.activeElement)) event.stopImmediatePropagation();
  }

  /** Past either end, Tab wraps around while reading and goes back to the board
   * in a hands-on step. */
  function handleControlTab(event: KeyboardEvent) {
    const all = buttons();
    const edge = event.shiftKey ? all[0] : all.at(-1);
    if (document.activeElement !== edge) return;
    event.preventDefault();
    if (session.handsOn) returnToBoard();
    else (event.shiftKey ? all.at(-1) : all[0])?.focus();
  }

  /**
   * Tab on the board goes to the controls. Every other key is left alone, and
   * so is a Tab somebody else has used: this runs last, so a completion being
   * accepted, a column being renamed or a custom Tab binding comes first.
   */
  function handleBoardTab(event: KeyboardEvent) {
    if (
      event.key !== "Tab" ||
      event.defaultPrevented ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      document.querySelector("dialog[open]")
    )
      return;
    const target = event.target;
    // From the header, Tab keeps walking through the page as usual.
    const onBoard =
      target === document.body || (target instanceof Element && target.closest(".deck") !== null);
    if (!onBoard) return;
    event.preventDefault();
    focusControls();
  }

  // ---- Position -----------------------------------------------------------

  let spotlight = $state<Box | null>(null);
  let position = $state({ left: 0, top: 0 });

  /** Follows the target through scrolling, resizing, layout changes and removal. */
  function updatePosition() {
    const box = view.target ? measureTarget(view.target) : null;
    if (
      box?.left !== spotlight?.left ||
      box?.top !== spotlight?.top ||
      box?.width !== spotlight?.width ||
      box?.height !== spotlight?.height
    ) {
      spotlight = box;
    }
    if (!coachmark) return;
    const next = placeCoachmark(
      box,
      { width: coachmark.offsetWidth, height: coachmark.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      !session.handsOn,
    );
    if (next.left !== position.left || next.top !== position.top) position = next;
  }

  onMount(() => {
    data.onBoardEvent = (event) => session.handleEvent(event);
    // On window in the bubble phase, after the board's own listener.
    window.addEventListener("keydown", handleBoardTab);
    // Only notes that input happened, before the board acts on it.
    const beginInput = () => session.beginInput();
    for (const type of INPUT_EVENTS) window.addEventListener(type, beginInput, true);
    window.addEventListener("keydown", handleOwnKey, true);
    window.addEventListener("paste", handlePaste, true);
    let frame = 0;
    const follow = () => {
      updatePosition();
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => {
      data.onBoardEvent = null;
      window.removeEventListener("keydown", handleBoardTab);
      for (const type of INPUT_EVENTS) window.removeEventListener(type, beginInput, true);
      window.removeEventListener("keydown", handleOwnKey, true);
      window.removeEventListener("paste", handlePaste, true);
      cancelAnimationFrame(frame);
    };
  });
</script>

{#if spotlight}
  <div
    class="spotlight"
    aria-hidden="true"
    style:left="{spotlight.left - 4}px"
    style:top="{spotlight.top - 4}px"
    style:width="{spotlight.width + 8}px"
    style:height="{spotlight.height + 8}px"
  ></div>
{:else if !session.handsOn}
  <div class="scrim" aria-hidden="true"></div>
{/if}

<div
  bind:this={coachmark}
  class="coachmark"
  role="dialog"
  tabindex="-1"
  aria-labelledby="tutorial-title"
  aria-describedby="tutorial-body"
  style:left="{position.left}px"
  style:top="{position.top}px"
  onfocusin={() => (hasFocus = true)}
  onfocusout={() => (hasFocus = false)}
  onkeydown={handleControlKey}
>
  <div aria-live="polite">
    <header>
      <h2 id="tutorial-title">{view.title}</h2>
      <span class="progress" aria-label="Step {session.index + 1} of {TUTORIAL_STEPS.length}"
        >{session.index + 1} / {TUTORIAL_STEPS.length}</span
      >
    </header>
    <p id="tutorial-body">{view.body}</p>
    {#if hints.length > 0}
      <ul class="hints">
        {#each hints as hint, index (index)}
          <li>
            {#if hint.keys.length > 0}
              <span class="keys">
                {#each hint.keys as key, i (i)}
                  {#if i > 0}<span class="separator"> / </span>{/if}<kbd>{key}</kbd>
                {/each}
              </span>
              <span>{hint.label}</span>
            {:else}
              <span>{hint.label}: {hint.fallback}</span>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
  {#if view.offerPracticeCard}
    <button
      type="button"
      class="practice"
      onclick={() => {
        selectPracticeCard();
        returnToBoard();
      }}>Go to the practice card</button
    >
  {/if}
  <div class="controls">
    <button
      bind:this={primaryButton}
      type="button"
      class="primary"
      onclick={() => session.next()}>{primaryLabel}</button
    >
    {#if session.index > 0}
      <button type="button" onclick={() => session.back()}>Back</button>
    {/if}
    {#if !session.isLast}
      <button type="button" class="exit" onclick={requestExit}>Exit tutorial</button>
    {/if}
  </div>
  {#if session.handsOn}
    <p class="tab-hint">
      {#if hasFocus}
        <kbd>Shift+Tab</kbd> back to the board
      {:else}
        <kbd>Tab</kbd> to reach these buttons
      {/if}
    </p>
  {/if}
</div>

{#if confirmingExit}
  <ConfirmDialog
    title="Exit tutorial"
    message="Leave the tutorial? You can continue from this step later: run Tutorial from the command palette."
    confirmLabel="Exit"
    onConfirm={exit}
    onClose={cancelExit}
  />
{/if}

<style>
  /* Only the coachmark takes the pointer; the board stays usable underneath. */
  .spotlight,
  .scrim {
    position: fixed;
    z-index: 10;
    pointer-events: none;
  }

  .scrim {
    inset: 0;
    background-color: rgba(0, 0, 0, 0.45);
  }

  .spotlight {
    border-radius: 8px;
    /* The accent color is reserved for the board's focus. */
    outline: 2px solid var(--text);
    box-shadow: 0 0 0 200vmax rgba(0, 0, 0, 0.45);
  }

  @media (prefers-reduced-motion: no-preference) {
    .spotlight {
      animation: spotlight-in 0.3s ease-out;
    }

    @keyframes spotlight-in {
      from {
        outline-offset: 12px;
        outline-color: transparent;
      }
    }
  }

  .coachmark {
    position: fixed;
    z-index: 11;
    width: 22rem;
    max-width: calc(100vw - 24px);
    max-height: calc(100vh - 24px);
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    padding: 1rem;
    background-color: var(--bg-secondary);
    border: 1px solid var(--text-muted);
    border-radius: 8px;
    box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
    color: var(--text);
    font-size: 0.875rem;
    line-height: 1.5;
    outline: none;
  }

  header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.75rem;
    margin-bottom: 0.375rem;
  }

  h2 {
    font-size: 1rem;
    font-weight: 600;
  }

  .progress {
    color: var(--text-muted);
    white-space: nowrap;
  }

  .hints {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    margin-top: 0.75rem;
    list-style: none;
  }

  .hints li {
    display: flex;
    align-items: baseline;
    gap: 0.625rem;
  }

  .keys {
    white-space: nowrap;
  }

  .separator {
    margin: 0 0.25rem;
    color: var(--text-muted);
  }

  kbd {
    display: inline-block;
    min-width: 1.5rem;
    padding: 0.0625rem 0.4375rem;
    background-color: var(--bg-primary);
    border: 1px solid var(--text-muted);
    border-bottom-width: 2px;
    border-radius: 4px;
    font-family: inherit;
    font-size: 0.875rem;
    text-align: center;
  }

  .controls {
    display: flex;
    gap: 0.5rem;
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

  button:hover {
    background-color: var(--bg-tertiary);
  }

  .primary:focus {
    background-color: var(--accent);
    border-color: var(--accent);
    color: #fff;
  }

  button:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 1px;
  }

  .practice {
    align-self: flex-start;
  }

  .exit {
    margin-left: auto;
  }

  .tab-hint {
    color: var(--text-muted);
    font-size: 0.75rem;
  }

  .tab-hint kbd {
    font-size: 0.75rem;
  }
</style>
