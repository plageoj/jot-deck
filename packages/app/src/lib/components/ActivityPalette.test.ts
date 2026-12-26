import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityPage, ChangeValue, RestoreOutcome, RestoreReport } from "#lib/types.ts";
import { makeChange } from "#lib/__fixtures__/models.ts";
import ActivityPalette from "./ActivityPalette.svelte";

const mockEnv = { tauri: true };
vi.mock("#lib/db/index.ts", () => ({ isTauri: () => mockEnv.tauri }));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  mockEnv.tauri = true;
});

const patch = (id: string, minute: number, extra = {}) =>
  makeChange(id, {
    op: "patch_card",
    target_id: `card-${id}`,
    before: { content: `${id} before` },
    after: { content: `${id} after` },
    created_at: `2026-01-01T00:0${minute}:00Z`,
    ...extra,
  });

const grouped: ActivityPage = {
  changes: [patch("b", 2), patch("a", 1)],
  labels: { "card-a": "Card A", "card-b": "Card B" },
  has_more: false,
};
const single: ActivityPage = { ...grouped, changes: [patch("a", 1)] };

const report = (outcomes: Record<string, RestoreOutcome>): RestoreReport => ({
  results: Object.entries(outcomes).map(([change_id, outcome]) => ({ change_id, ...outcome })),
  undo: [],
});
const restored: RestoreOutcome = { status: "restored", placed_at_end: false };

function setup(
  page: ActivityPage | Error,
  onRestore = vi.fn(
    async (_ids: string[], _confirmed?: ChangeValue): Promise<RestoreReport> => report({}),
  ),
) {
  const load = vi.fn(async (_limit: number) => {
    if (page instanceof Error) throw page;
    return page;
  });
  const { container } = render(ActivityPalette, {
    cardId: null,
    load,
    listReporters: async () => [
      {
        reporter_id: "rep-1",
        name: "Mic",
        deck_ids: null,
        command: "",
        args: [],
        env: {},
        deny: [],
        max_writes_per_min: null,
        allowed_columns: null,
      },
    ],
    boardLabel: () => null,
    onRestore,
    onClose: () => {},
  });
  const dialog = screen.getByRole("dialog", { hidden: true });
  const press = (key: string, init = {}) => fireEvent.keyDown(dialog, { key, ...init });
  const rows = () =>
    [...container.querySelectorAll(".palette-item")].map((row) =>
      (row.textContent ?? "").replace(/\s+/g, " ").trim(),
    );
  const pane = () => (container.querySelector(".palette-detail")?.textContent ?? "").replace(/\s+/g, " ");
  return { container, load, onRestore, press, rows, pane };
}

describe("ActivityPalette", () => {
  it("lists a group with its changes and restores it as a whole", async () => {
    const onRestore = vi.fn(async () =>
      report({ b: restored, a: { status: "locked" } }),
    );
    const { rows, press, pane } = setup(grouped, onRestore);
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows()[0]).toContain("Claude Code · 2 changes");
    expect(rows()[1]).toContain("Edited card Card B");
    expect(pane()).toContain("2 × Edited card");

    await press("Enter");
    expect(onRestore).toHaveBeenCalledWith(["b", "a"], undefined);
    await waitFor(() => expect(pane()).toContain("Restored 1 of 2. Not restored:"));
    expect(pane()).toContain("Edited card “Card A” — being edited or streamed");
    expect(rows()[1]).toContain("✓ restored");
    expect(rows()[2]).toContain("being edited or streamed");
  });

  it("shows the diff of the selected change and restores just that one", async () => {
    const onRestore = vi.fn(async () => report({ b: { status: "restored", placed_at_end: true } }));
    const { rows, press, pane, container } = setup(grouped, onRestore);
    await waitFor(() => expect(rows()).toHaveLength(3));
    await press("ArrowDown");
    expect(container.querySelector(".diff-line.removed")?.textContent).toContain("b before");
    expect(container.querySelector(".diff-line.added")?.textContent).toContain("b after");

    await fireEvent.click(screen.getByRole("button", { name: /^Restore/, hidden: true }));
    expect(onRestore).toHaveBeenCalledWith(["b"], undefined);
    await waitFor(() => expect(pane()).toContain("placed at the end"));
  });

  it("asks before replacing a later edit and confirms the value it showed", async () => {
    const outcomes: RestoreReport[] = [
      report({ a: { status: "changed", current: { content: "mine" } } }),
      report({ a: restored }),
    ];
    const onRestore = vi.fn(async () => outcomes.shift()!);
    const { rows, press, pane } = setup(single, onRestore);
    await waitFor(() => expect(rows()).toHaveLength(1));

    await press("Enter");
    await waitFor(() => expect(pane()).toContain("Changed since this write"));
    expect(pane()).toContain("mine");
    // A held key must not answer the question it brought up.
    await press("Enter", { repeat: true });
    expect(onRestore).toHaveBeenCalledTimes(1);

    await press("Enter");
    expect(onRestore).toHaveBeenLastCalledWith(["a"], { content: "mine" });
    await waitFor(() => expect(pane()).toContain("Restored."));
  });

  it("reports a refusal and a failed restore in the pane", async () => {
    const onRestore = vi.fn(async () => report({ a: { status: "in_trash" } }));
    const { rows, press, pane } = setup(single, onRestore);
    await waitFor(() => expect(rows()).toHaveLength(1));
    await press("Enter");
    await waitFor(() => expect(pane()).toContain("Not restored: in the trash."));

    onRestore.mockRejectedValueOnce({ message: "db is busy" });
    await press("Enter");
    await waitFor(() => expect(pane()).toContain("Failed to restore: db is busy"));
  });

  it("ignores Enter while an IME composition is being confirmed", async () => {
    const { rows, press, onRestore } = setup(single);
    await waitFor(() => expect(rows()).toHaveLength(1));
    await press("Enter", { isComposing: true });
    expect(onRestore).not.toHaveBeenCalled();
  });

  it("selects on click instead of restoring, and scrolls the pane by key", async () => {
    const { rows, press, onRestore, container } = setup(grouped);
    await waitFor(() => expect(rows()).toHaveLength(3));
    const buttons = container.querySelectorAll(".palette-item-button");
    await fireEvent.mouseEnter(buttons[1]);
    expect(container.querySelector(".palette-item.selected")?.textContent).toContain("2 changes");
    await fireEvent.click(buttons[2]);
    expect(container.querySelector(".palette-item.selected")?.textContent).toContain("Card A");
    expect(onRestore).not.toHaveBeenCalled();

    const pane = container.querySelector<HTMLElement>(".palette-detail")!;
    Object.defineProperty(pane, "clientHeight", { value: 100 });
    await press("PageDown");
    expect(pane.scrollTop).toBe(80);
    await press("PageUp");
    expect(pane.scrollTop).toBe(0);
  });

  it("loads older changes on request", async () => {
    const { rows, press, load } = setup({ ...single, has_more: true });
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(load).toHaveBeenCalledWith(500);
    await press("ArrowDown");
    await press("Enter");
    await waitFor(() => expect(load).toHaveBeenLastCalledWith(1000));
  });

  it("names Reporters by their registration", async () => {
    const { rows } = setup({
      ...single,
      changes: [patch("a", 1, { author: { source: "reporter", id: "rep-1", label: null } })],
    });
    await waitFor(() => expect(rows()[0]).toContain("Mic"));
  });

  it("says so when there is nothing", async () => {
    setup({ changes: [], labels: {}, has_more: false });
    expect(await screen.findByText("No external changes in the last 30 days")).toBeTruthy();
  });

  it("says so when loading failed", async () => {
    setup(new Error("nope"));
    expect(await screen.findByText(/Failed to load the activity: nope/)).toBeTruthy();
  });

  it("points to the desktop app in a browser", async () => {
    mockEnv.tauri = false;
    const { load } = setup(grouped);
    expect(screen.getByText("Download the desktop app").getAttribute("href")).toContain(
      "jot-deck.com",
    );
    expect(load).not.toHaveBeenCalled();
  });
});
