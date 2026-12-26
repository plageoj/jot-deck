<script lang="ts">
  import { onMount } from "svelte";
  import {
    authorName,
    changeTarget,
    changeVerb,
    confirmationText,
    groupChanges,
    recordedDiff,
    refusalText,
    restoreDiff,
    type ChangeGroup,
    type DiffLine,
  } from "#lib/activity.ts";
  import { isTauri } from "#lib/db/index.ts";
  import { relativeTime } from "#lib/relativeTime.ts";
  import type {
    ActivityPage,
    ChangeRecord,
    ChangeValue,
    ReporterConfig,
    RestoreOutcome,
    RestoreReport,
  } from "#lib/types.ts";
  import { DESKTOP_DOWNLOAD_URL } from "#lib/webDemo.ts";
  import PaletteDialog, { type PaletteItem } from "./PaletteDialog.svelte";

  interface Props {
    /** Limits the view to one card's history; `null` shows the whole deck. */
    cardId: string | null;
    /** Loads the newest `limit` changes. */
    load: (limit: number) => Promise<ActivityPage>;
    listReporters: () => Promise<ReporterConfig[]>;
    /** Card text or column name from the board, for ids the page has no label for. */
    boardLabel: (id: string) => string | null;
    onRestore: (changeIds: string[], confirmed?: ChangeValue) => Promise<RestoreReport>;
    onClose: () => void;
  }

  let { cardId, load, listReporters, boardLabel, onRestore, onClose }: Props = $props();

  const PAGE_SIZE = 500;
  const desktop = isTauri();

  type ActivityItem = PaletteItem &
    (
      /** `partial`: older changes of the group may not be loaded yet. */
      | { kind: "group"; group: ChangeGroup; partial: boolean }
      | { kind: "change"; change: ChangeRecord; grouped: boolean }
      | { kind: "more" }
    );

  let page = $state.raw<ActivityPage | null>(null);
  let reporterNames = $state.raw<Record<string, string>>({});
  let limit = PAGE_SIZE;
  /** Failure of the last load or restore. */
  let error = $state<string | null>(null);
  /** What restoring each change came to, while the palette is open. */
  let outcomes = $state<Record<string, RestoreOutcome>>({});
  let busy = $state(false);
  /** Bumped after each run, when the pane shows its result. */
  let runs = $state(0);
  /** The confirmed value had changed again, so the question is asked anew. */
  let askedAgain = $state(false);
  let palette = $state<{ focusInput: () => void } | null>(null);

  const label = (id: string) => page?.labels[id] ?? boardLabel(id);
  const nameOf = (change: ChangeRecord) => authorName(change.author, reporterNames);

  let items = $derived.by<ActivityItem[]>(() => {
    if (!page) return [];
    const list: ActivityItem[] = [];
    const groups = groupChanges(page.changes);
    for (const group of groups) {
      const partial = page.has_more && group === groups.at(-1);
      const [newest] = group.changes;
      const grouped = group.changes.length > 1;
      if (grouped) {
        list.push({
          kind: "group",
          // Loading older changes can only extend a group at its old end.
          id: `group:${newest.id}`,
          label: `${nameOf(newest)} · ${group.changes.length}${partial ? "+" : ""} changes`,
          group,
          partial,
        });
      }
      for (const change of group.changes) {
        list.push({
          kind: "change",
          id: change.id,
          label: `${changeVerb(change)} ${changeTarget(change, label)} ${nameOf(change)}`,
          change,
          grouped,
        });
      }
    }
    if (page.has_more) list.push({ kind: "more", id: "more", label: "Load older changes" });
    return list;
  });

  let emptyMessage = $derived.by(() => {
    if (error) return error;
    if (!page) return "Loading...";
    return page.changes.length === 0
      ? "No external changes in the last 30 days"
      : "No matching items";
  });

  /** Tauri commands reject with a plain `{ message }`. */
  function messageOf(e: unknown): string {
    const message = (e as { message?: unknown } | null)?.message;
    return typeof message === "string" ? message : String(e);
  }

  async function reload(): Promise<boolean> {
    error = null;
    try {
      const loaded = await load(limit);
      // Leave out what was written since the palette opened: new rows on top
      // would move the selection to an item the user did not pick.
      const newest = page?.changes[0]?.id;
      const start = loaded.changes.findIndex((change) => change.id === newest);
      page = start > 0 ? { ...loaded, changes: loaded.changes.slice(start) } : loaded;
      return true;
    } catch (e) {
      error = `Failed to load the activity: ${messageOf(e)}`;
      return false;
    }
  }

  /** Load the rest of the oldest loaded group. */
  async function completeGroup(groupId: string) {
    const isPartial = () =>
      items.some((item) => item.kind === "group" && item.id === groupId && item.partial);
    while (isPartial()) {
      limit *= 2;
      if (!(await reload())) return;
    }
  }

  onMount(() => {
    if (!desktop) return;
    void reload();
    // Names only; without them Reporters are listed under a generic name.
    listReporters().then(
      (reporters) => {
        reporterNames = Object.fromEntries(reporters.map((r) => [r.reporter_id, r.name]));
      },
      () => {},
    );
  });

  async function run(item: ActivityItem) {
    if (busy) return;
    busy = true;
    askedAgain = false;
    // A clicked button is disabled or replaced below and would drop the focus.
    palette?.focusInput();
    try {
      if (item.kind === "more") {
        limit += PAGE_SIZE;
        await reload();
        return;
      }
      if (item.kind === "group" && item.partial) {
        await completeGroup(item.id);
        return;
      }
      error = null;
      const changes = item.kind === "group" ? item.group.changes : [item.change];
      // The pane is showing this value, so running the item again confirms it.
      const shown = item.kind === "change" ? outcomes[item.change.id] : undefined;
      const confirmed = shown?.status === "changed" ? $state.snapshot(shown.current) : undefined;
      const report = await onRestore(
        changes.map((c) => c.id),
        confirmed,
      );
      for (const { change_id, ...outcome } of report.results) outcomes[change_id] = outcome;
      askedAgain =
        confirmed !== undefined && report.results.some((r) => r.status === "changed");
    } catch (e) {
      error = `Failed to restore: ${messageOf(e)}`;
    } finally {
      busy = false;
      runs++;
    }
  }

  /** Counts per kind of change, e.g. "3 × Edited card". */
  function countVerbs(changes: ChangeRecord[]): [string, number][] {
    const counts = new Map<string, number>();
    for (const change of changes) {
      const verb = changeVerb(change);
      counts.set(verb, (counts.get(verb) ?? 0) + 1);
    }
    return [...counts];
  }

  const localTime = (iso: string) => new Date(iso).toLocaleString();
</script>

<PaletteDialog
  bind:this={palette}
  {items}
  label={cardId ? "Card history" : "Activity"}
  placeholder={cardId ? "Search this card's external changes..." : "Search external changes..."}
  {emptyMessage}
  empty={desktop ? undefined : desktopOnly}
  onSelect={run}
  {onClose}
  renderItem={row}
  {detail}
  detailVersion={runs}
/>

{#snippet desktopOnly()}
  <p>Changes made by AI agents and Reporters are listed here. Available in the desktop app.</p>
  <p>
    <a href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noopener">Download the desktop app</a>
  </p>
{/snippet}

{#snippet row(item: ActivityItem)}
  {#if item.kind === "group"}
    <span class="row-text group">{item.label}</span>
    <span class="row-meta">{relativeTime(item.group.changes[0].created_at)}</span>
  {:else if item.kind === "change"}
    {@const outcome = outcomes[item.change.id]}
    <span class="row-text" class:grouped={item.grouped}>
      <span class="row-verb">{changeVerb(item.change)}</span>
      {changeTarget(item.change, label)}
    </span>
    <span class="row-meta">
      {#if outcome}
        {outcome.status === "restored" ? "✓ restored" : refusalText(outcome)}
      {:else if !item.grouped}
        {nameOf(item.change)} · {relativeTime(item.change.created_at)}
      {/if}
    </span>
  {:else}
    <span class="row-text row-verb">{item.label}</span>
  {/if}
{/snippet}

{#snippet diff(lines: DiffLine[])}
  <div class="diff">
    {#each lines as line, i (i)}
      <div class="diff-line {line.type}">
        <span class="diff-sign"
          >{line.type === "added" ? "+" : line.type === "removed" ? "-" : " "}</span
        ><span class="diff-text">{line.text}</span>
      </div>
    {/each}
  </div>
{/snippet}

{#snippet action(item: ActivityItem, text: string)}
  <button type="button" class="action" disabled={busy} onclick={() => run(item)}>
    {#if busy}Working…{:else}{text} <kbd>⏎</kbd>{/if}
  </button>
{/snippet}

{#snippet detail(item: ActivityItem)}
  {#if error}
    <p class="notice" role="alert">{error}</p>
  {/if}
  {#if item.kind === "group"}
    {@const { changes } = item.group}
    {@const tried = changes.filter((c) => outcomes[c.id])}
    <h3>{nameOf(changes[0])}</h3>
    <p class="muted">
      {localTime(changes[changes.length - 1].created_at)} – {localTime(changes[0].created_at)}
    </p>
    <ul class="counts">
      {#each countVerbs(changes) as [verb, count] (verb)}
        <li>{count} × {verb}</li>
      {/each}
    </ul>
    {#if item.partial}
      <p class="notice">
        Older changes of this group may not be loaded yet. Load all of them to restore the group.
      </p>
      {@render action(item, "Load the whole group")}
    {:else if tried.length > 0}
      {@const skipped = tried.filter((c) => outcomes[c.id].status !== "restored")}
      <p class="notice" role="status">
        Restored {tried.length - skipped.length} of {changes.length}.
        {#if skipped.length > 0}Not restored:{/if}
      </p>
      <ul class="skipped">
        {#each skipped as change (change.id)}
          <li>
            {changeVerb(change)} “{changeTarget(change, label)}” — {refusalText(
              outcomes[change.id],
            )}
          </li>
        {/each}
      </ul>
      {@render action(item, "Restore all")}
    {:else}
      <p class="muted">
        Restores all {changes.length} changes, newest first. Changes that need a closer look are
        skipped and listed here.
      </p>
      {@render action(item, "Restore all")}
    {/if}
  {:else if item.kind === "change"}
    {@const { change } = item}
    {@const outcome = outcomes[change.id]}
    <h3>{changeVerb(change)}</h3>
    <p class="muted">{nameOf(change)} · {localTime(change.created_at)}</p>
    {#if outcome?.status === "changed"}
      <p class="notice" role="alert">
        {#if askedAgain}
          Changed again just now.
        {:else if !outcome.current.exposes && !outcome.current.deleted}
          Changed since this write.
        {/if}
        {confirmationText(change, outcome.current)}
      </p>
      {@render diff(restoreDiff(change, outcome.current, label))}
      {@render action(item, "Restore anyway")}
    {:else}
      {@render diff(recordedDiff(change, label))}
      {#if outcome?.status === "restored"}
        <p class="notice" role="status">
          {outcome.placed_at_end
            ? "Restored. Its former neighbor is gone, so it was placed at the end."
            : "Restored."}
        </p>
      {:else}
        {#if outcome}
          <p class="notice" role="status">Not restored: {refusalText(outcome)}.</p>
        {/if}
        {@render action(item, "Restore")}
      {/if}
    {/if}
  {/if}
{/snippet}

<style>
  .row-text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 0.875rem;
    color: var(--text);
  }

  .row-text.group {
    font-weight: 600;
  }

  .row-text.grouped {
    padding-left: 1rem;
  }

  .row-verb,
  .row-meta {
    color: var(--text-muted);
  }

  .row-meta {
    flex-shrink: 0;
    margin-left: 0.75rem;
    font-size: 0.875rem;
  }

  h3 {
    font-size: 1rem;
    color: var(--text);
    overflow-wrap: anywhere;
  }

  .muted {
    margin-bottom: 0.75rem;
    font-size: 0.875rem;
    color: var(--text-muted);
  }

  .notice {
    margin: 0.75rem 0;
    padding: 0.5rem 0.75rem;
    border-left: 3px solid var(--accent);
    background-color: var(--bg-primary);
    font-size: 0.875rem;
    color: var(--text);
  }

  .counts,
  .skipped {
    margin: 0 0 0.75rem 1.25rem;
    font-size: 0.875rem;
    color: var(--text);
    overflow-wrap: anywhere;
  }

  .diff {
    border: 1px solid var(--bg-tertiary);
    border-radius: 4px;
    background-color: var(--bg-primary);
    font-size: 0.875rem;
    color: var(--text);
  }

  .diff-line {
    display: flex;
    padding: 0 0.5rem;
  }

  .diff-line.added {
    background-color: rgba(46, 160, 67, 0.25);
  }

  .diff-line.removed {
    background-color: rgba(248, 81, 73, 0.25);
  }

  .diff-sign {
    flex: 0 0 1rem;
    font-family: monospace;
    white-space: pre;
  }

  .diff-text {
    flex: 1;
    min-width: 0;
    min-height: 1.5em;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .action {
    margin-top: 0.75rem;
    padding: 0.4rem 0.8rem;
    border: 1px solid var(--input-border);
    border-radius: 4px;
    background-color: var(--input-bg);
    color: var(--text);
    font-size: 0.875rem;
    cursor: pointer;
  }

  .action:hover,
  .action:focus {
    outline: none;
    border-color: var(--input-border-focus);
  }

  .action:disabled {
    opacity: 0.6;
    cursor: default;
  }

  a {
    color: var(--accent);
  }
</style>
