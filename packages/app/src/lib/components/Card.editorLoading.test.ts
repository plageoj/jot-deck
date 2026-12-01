import { fireEvent, render, waitFor } from "@testing-library/svelte";
import { describe, it, expect, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import Card from "./Card.svelte";
import { makeCard } from "#lib/__fixtures__/models.ts";
import type { EditSession } from "#lib/deckData.svelte.ts";

// The editor is not preloaded here, so every Card has to load it lazily.
const loadCardEditor = vi.fn();
vi.mock("#lib/cardEditorLoader.ts", () => ({
  getLoadedCardEditor: () => null,
  loadCardEditor: () => loadCardEditor(),
}));

const CONTENT = "hello";
const session: EditSession = {
  cardId: "card-1",
  owner: "owner-1",
  expectedUpdatedAt: "2026-01-01T00:00:00Z",
};

function renderEditing(props: Record<string, unknown>) {
  return render(Card, {
    props: {
      card: makeCard("card-1", "col-1", { content: CONTENT }),
      editing: true,
      editSession: session,
      ...props,
    },
  });
}

describe("Card editor loading", () => {
  it("shows the content until the editor loads, then mounts it", async () => {
    let resolve!: (component: unknown) => void;
    loadCardEditor.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const onCancelEdit = vi.fn(async (_session: EditSession) => true);
    const { container } = renderEditing({ onCancelEdit });

    expect(container.querySelector(".cm-editor")).toBeNull();
    expect(container.querySelector(".card-content")?.textContent).toBe(CONTENT);

    resolve((await import("./CardEditor.svelte")).default);
    const dom = await waitFor(() => {
      const editor = container.querySelector<HTMLElement>(".cm-editor");
      if (!editor) throw new Error("editor not mounted yet");
      return editor;
    });
    const view = EditorView.findFromDOM(dom);
    if (!view) throw new Error("CodeMirror view was not mounted");

    await fireEvent.keyDown(view.contentDOM, { key: "Escape" });
    expect(onCancelEdit).toHaveBeenCalledWith(session);
  });

  it("leaves edit focus even when releasing the session fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    loadCardEditor.mockRejectedValueOnce(new Error("chunk load failed"));
    const onCancelEdit = vi.fn(async (_session: EditSession) => false);
    const onExitEdit = vi.fn((_session: EditSession) => {});
    renderEditing({ onCancelEdit, onExitEdit });

    await waitFor(() => expect(onExitEdit).toHaveBeenCalledWith(session));
    expect(onCancelEdit).toHaveBeenCalledWith(session);
  });
});
