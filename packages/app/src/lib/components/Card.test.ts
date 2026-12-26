import { fireEvent, render } from "@testing-library/svelte";
import { describe, it, expect, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import Card from "./Card.svelte";
import { loadCardEditor } from "#lib/cardEditorLoader.ts";
import { makeCard } from "#lib/__fixtures__/models.ts";
import type { EditSession } from "#lib/deckData.svelte.ts";

const openExternalUrl = vi.fn(async (_url: string) => {});
vi.mock("#lib/externalLinks.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("#lib/externalLinks.ts")>()),
  openExternalUrl: (url: string) => openExternalUrl(url),
}));

const CONTENT = "hello world";
const session: EditSession = {
  cardId: "card-1",
  owner: "owner-1",
  expectedUpdatedAt: "2026-01-01T00:00:00Z",
};

describe("Card editing", () => {
  it("opens the editor at the entry position and reports the cursor with the save", async () => {
    const onSave = vi.fn(
      async (_session: EditSession, _content: string, _release: boolean, _cursor: number) =>
        true,
    );
    await loadCardEditor();
    const { container } = render(Card, {
      props: {
        card: makeCard("card-1", "col-1", { content: CONTENT }),
        editing: true,
        editSession: session,
        editEntry: "end",
        onSave,
      },
    });
    const dom = container.querySelector<HTMLElement>(".cm-editor");
    const view = dom && EditorView.findFromDOM(dom);
    if (!view) throw new Error("CodeMirror view was not mounted");

    expect(view.state.selection.main.head).toBe(CONTENT.length);

    await fireEvent.keyDown(view.contentDOM, { key: "Enter", ctrlKey: true });

    expect(onSave).toHaveBeenCalledWith(session, CONTENT, true, CONTENT.length);
  });
});

describe("Card link hints", () => {
  it("clicking a hint opens it and re-focuses the card without starting an edit", async () => {
    const onFocusCard = vi.fn();
    const onStartEdit = vi.fn();
    const { getByText } = render(Card, {
      props: {
        card: makeCard("card-1", "col-1", { content: "https://a.example https://b.example" }),
        focused: true,
        linkHints: {
          cardId: "card-1",
          links: [
            { url: "https://a.example", label: null },
            { url: "https://b.example", label: "Docs" },
          ],
          typed: "",
        },
        onFocusCard,
        onStartEdit,
      },
    });

    await fireEvent.click(getByText("2"));

    expect(openExternalUrl).toHaveBeenCalledWith("https://b.example");
    expect(onFocusCard).toHaveBeenCalledOnce();
    expect(onStartEdit).not.toHaveBeenCalled();
  });

  it("shows a labelled link's display text next to its URL", () => {
    const { container } = render(Card, {
      props: {
        card: makeCard("card-1", "col-1", { content: "[Docs](https://b.example) https://a.example" }),
        focused: true,
        linkHints: {
          cardId: "card-1",
          links: [
            { url: "https://b.example", label: "Docs" },
            { url: "https://a.example", label: null },
          ],
          typed: "",
        },
      },
    });

    const hints = [...container.querySelectorAll(".link-hints button")].map(
      (hint) => hint.textContent,
    );
    expect(hints).toEqual(["1Docshttps://b.example", "2https://a.example"]);
  });
});

describe("Card external rewrite mark", () => {
  const mark = (props: { editing?: boolean; streamingText?: string }) =>
    render(Card, {
      props: { card: makeCard("card-1", "col-1"), rewritten: true, ...props },
    }).container.querySelector(".card-rewritten");

  it("names the key that opens the history", () => {
    expect(mark({})?.getAttribute("title")).toBe("Rewritten by an external tool (t: history)");
  });

  it("gives way to the editor and to a stream", () => {
    expect(mark({ editing: true })).toBeNull();
    expect(mark({ streamingText: "…" })).toBeNull();
  });
});
