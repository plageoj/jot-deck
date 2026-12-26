import type TutorialComponent from "#lib/components/tutorial/Tutorial.svelte";

/** Keeps the tutorial out of the startup chunk; most launches never show it. */
export async function loadTutorial(): Promise<typeof TutorialComponent> {
  return (await import("#lib/components/tutorial/Tutorial.svelte")).default;
}
