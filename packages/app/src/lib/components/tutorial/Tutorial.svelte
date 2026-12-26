<script lang="ts">
  import { untrack } from "svelte";
  import type { DeckData } from "#lib/deckData.svelte.ts";
  import type { FocusManager } from "#lib/focusManager.svelte.ts";
  import { settingsStore, type TutorialState } from "#lib/settings.svelte.ts";
  import { TUTORIAL_STEPS, TUTORIAL_VERSION } from "#lib/tutorial/steps.ts";
  import TutorialGuide from "./TutorialGuide.svelte";
  import TutorialPrompt from "./TutorialPrompt.svelte";

  interface Props {
    entry: "firstLaunch" | "manual";
    data: DeckData;
    focus: FocusManager;
    onClose: () => void;
  }

  let { entry, data, focus, onClose }: Props = $props();

  const saved = untrack(() => settingsStore.state.tutorial);
  const resumeStep =
    saved.version === TUTORIAL_VERSION &&
    saved.lastStep > 1 &&
    saved.lastStep <= TUTORIAL_STEPS.length
      ? saved.lastStep
      : null;

  let stage = $state<"offer" | "resume" | "running">(
    untrack(() => (entry === "firstLaunch" ? "offer" : resumeStep ? "resume" : "running")),
  );
  let startStep = $state(1);
  let guide = $state<{ focusControls: () => void } | null>(null);

  /** Called when the tutorial is asked for while it is already open. */
  export function focusControls() {
    guide?.focusControls();
  }

  function save(changes: Partial<TutorialState>) {
    settingsStore.update("tutorial", {
      ...settingsStore.state.tutorial,
      ...changes,
      version: TUTORIAL_VERSION,
    });
  }

  function start(step: number) {
    save({ prompted: true, lastStep: step });
    startStep = step;
    stage = "running";
  }

  function skip() {
    save({ prompted: true });
    onClose();
  }
</script>

{#if stage === "offer"}
  <TutorialPrompt
    title="New to Jot Deck?"
    message="A short hands-on tour teaches the main keys in a couple of minutes. You can take it any time from the command palette or Settings."
    primaryLabel="Start tutorial"
    secondaryLabel="Skip for now"
    onPrimary={() => start(1)}
    onSecondary={skip}
    onDismiss={skip}
  />
{:else if stage === "resume" && resumeStep}
  <TutorialPrompt
    title="Continue the tutorial?"
    message="You left at step {resumeStep} of {TUTORIAL_STEPS.length}."
    primaryLabel="Continue"
    secondaryLabel="Start over"
    onPrimary={() => start(resumeStep)}
    onSecondary={() => start(1)}
    onDismiss={onClose}
  />
{:else}
  <TutorialGuide
    bind:this={guide}
    {data}
    {focus}
    {startStep}
    onStepChange={(lastStep) => save({ lastStep })}
    onFinish={() => {
      save({ completed: true, prompted: true, lastStep: 0 });
      onClose();
    }}
    onExit={onClose}
  />
{/if}
