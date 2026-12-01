import { render, waitFor } from "@testing-library/svelte";
import { describe, it, expect, vi } from "vitest";
import Card from "./Card.svelte";
import { makeCard } from "#lib/__fixtures__/models.ts";
import type { EditSession } from "#lib/deckData.svelte.ts";

vi.mock("#lib/cardEditorLoader.ts", () => ({
  getLoadedCardEditor: () => null,
  loadCardEditor: () => Promise.reject(new Error("chunk load failed")),
}));

const session: EditSession = {
  cardId: "card-1",
  owner: "owner-1",
  expectedUpdatedAt: "2026-01-01T00:00:00Z",
};

describe("Card editor load failure", () => {
  it("leaves edit focus even when releasing the session fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onCancelEdit = vi.fn(async (_session: EditSession) => false);
    const onExitEdit = vi.fn((_session: EditSession) => {});
    render(Card, {
      props: {
        card: makeCard("card-1", "col-1", { content: "hello" }),
        editing: true,
        editSession: session,
        onCancelEdit,
        onExitEdit,
      },
    });

    await waitFor(() => expect(onExitEdit).toHaveBeenCalledWith(session));
    expect(onCancelEdit).toHaveBeenCalledWith(session);
  });
});
