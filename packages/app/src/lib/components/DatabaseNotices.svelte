<script lang="ts">
  import { webDatabaseStatus } from "#lib/db/web-database-status.svelte.ts";
  import { isWebDemo } from "#lib/webDemo.ts";

  interface Props {
    /** Name of the deck on screen, for the notices in other tabs. */
    deckName: string | null;
  }

  let { deckName }: Props = $props();

  $effect(() => {
    webDatabaseStatus.deckName = deckName;
  });

  const status = $derived(webDatabaseStatus.current);
  const otherTab = $derived(
    status?.blocked?.deckName
      ? `Another Jot Deck tab ("${status.blocked.deckName}")`
      : "Another Jot Deck tab",
  );
</script>

<!-- None of these can be dismissed: each stays true until the user acts. -->
{#if status}
  {#if !status.persistent && !isWebDemo()}
    <div class="banner" role="note">
      Notes are not saved in this tab. They are gone when you close or reload it.
    </div>
  {/if}
  {#if status.outdated === "cut-off"}
    <div class="banner warning" role="alert">
      <span
        >Saving is paused. Jot Deck was updated in another tab. Copy any unsaved text, then
        reload this tab.</span
      >
      <button type="button" onclick={() => location.reload()}>Reload</button>
    </div>
  {:else if status.outdated}
    <div class="banner" role="status">
      <span>Jot Deck was updated. Save what you are editing, then reload this tab.</span>
      <button type="button" onclick={() => location.reload()}>Reload</button>
    </div>
  {/if}
  <!-- No reload button for these two: it would not help, and lose the waiting writes. -->
  {#if status.blocked?.reason === "unresponsive"}
    <div class="banner warning" role="alert">
      Saving is paused. {otherTab} isn't responding. Switch to that tab or close it to continue.
    </div>
  {:else if status.blocked}
    <div class="banner warning" role="alert">
      Saving is paused. {otherTab} runs an older version of Jot Deck. Reload that tab to continue.
    </div>
  {:else if status.openFailure?.isRetrying && status.outdated !== "cut-off"}
    <div class="banner warning" role="alert">
      Saving is paused. Jot Deck could not open its database and is trying again.
    </div>
  {:else if status.openFailure && status.outdated !== "cut-off"}
    <div class="banner warning" role="alert">
      <span
        >Saving is paused. Jot Deck could not open its database: {status.openFailure.message}
        Copy any unsaved text, then reload this tab.</span
      >
      <button type="button" onclick={() => location.reload()}>Reload</button>
    </div>
  {/if}
{/if}

<style>
  .banner {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
    padding: 0.5rem 1rem;
    background-color: var(--accent);
    color: #fff;
    font-size: 0.875rem;
    overflow-wrap: anywhere;
    flex-shrink: 0;
  }

  .banner.warning {
    background-color: #b91c1c;
  }

  .banner button {
    padding: 0.25rem 0.625rem;
    border: 1px solid rgba(255, 255, 255, 0.4);
    border-radius: 4px;
    background-color: transparent;
    color: inherit;
    font-size: 0.875rem;
    cursor: pointer;
  }

  .banner button:hover {
    background-color: rgba(255, 255, 255, 0.1);
  }
</style>
