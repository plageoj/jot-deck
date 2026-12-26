import { beforeEach, describe, expect, it } from "vitest";
import { createInProcessBackend } from "./__fixtures__/inProcessBackend";
import type { Column, Deck } from "../types";
import type { DatabaseBackend } from "./types";

let backend: DatabaseBackend;
let deck: Deck;
let column: Column;

beforeEach(async () => {
  backend = createInProcessBackend();
  deck = await backend.createDeck({ name: "Deck" });
  column = await backend.createColumn({ deck_id: deck.id });
});

describe("Web backend decks", () => {
  it("updates only the given fields", async () => {
    expect(deck.sort_order).toBe("created_desc");
    const renamed = await backend.updateDeck(deck.id, "Renamed");
    expect(renamed).toMatchObject({ name: "Renamed", sort_order: "created_desc" });
    const sorted = await backend.updateDeck(deck.id, undefined, "name_asc");
    expect(sorted).toMatchObject({ name: "Renamed", sort_order: "name_asc" });
    expect(await backend.getAllDecks()).toEqual([sorted]);
  });

  it("deletes a deck with everything in it, and nothing else", async () => {
    await backend.createCard({ column_id: column.id, content: "gone #tag" });
    const other = await backend.createDeck({ name: "Other" });
    const otherColumn = await backend.createColumn({ deck_id: other.id });
    const kept = await backend.createCard({ column_id: otherColumn.id, content: "kept #tag" });

    await backend.deleteDeck(deck.id);

    await expect(backend.getDeck(deck.id)).rejects.toThrow(`Deck not found: ${deck.id}`);
    await expect(backend.getColumn(column.id)).rejects.toThrow(`Column not found: ${column.id}`);
    expect(await backend.getCardsByTag(other.id, "tag")).toEqual([kept.id]);
  });
});

describe("Web backend columns", () => {
  it("names columns by count and inserts at a clamped position", async () => {
    expect(column.name).toBe("Column 1");
    await backend.createColumn({ deck_id: deck.id, name: "First", position: -5 });
    await backend.createColumn({ deck_id: deck.id, name: "Last", position: 99 });
    const columns = await backend.getColumnsByDeck(deck.id);
    expect(columns.map((c) => [c.name, c.position])).toEqual([
      ["First", 0],
      ["Column 1", 1],
      ["Last", 2],
    ]);
  });

  it("clears a description with an empty string and limits its length except on restore", async () => {
    const described = await backend.updateColumn(column.id, undefined, "About", true);
    expect(described).toMatchObject({ name: "Column 1", description: "About", private: true });

    const long = "x".repeat(141);
    await expect(backend.updateColumn(column.id, undefined, long)).rejects.toThrow();
    expect((await backend.getColumn(column.id)).description).toBe("About");
    const restored = await backend.updateColumn(column.id, undefined, long, undefined, true);
    expect(restored.description).toBe(long);

    expect((await backend.updateColumn(column.id, undefined, "")).description).toBeNull();
  });

  it("moves a column right and lists deleted ones", async () => {
    const second = await backend.createColumn({ deck_id: deck.id });
    expect((await backend.moveColumn(column.id, 99)).position).toBe(1);
    expect((await backend.getColumn(second.id)).position).toBe(0);
    expect((await backend.moveColumn(column.id, 1)).position).toBe(1);

    await backend.deleteColumn(second.id);
    expect((await backend.getDeletedColumns(deck.id)).map((c) => c.id)).toEqual([second.id]);
  });
});

describe("Web backend cards", () => {
  it("appends a card moved to another column and closes the gap behind it", async () => {
    const target = await backend.createColumn({ deck_id: deck.id });
    const a = await backend.createCard({ column_id: column.id, content: "a" });
    const b = await backend.createCard({ column_id: column.id, content: "b" });
    await backend.createCard({ column_id: target.id, content: "c" });

    expect(await backend.moveCardToColumn(a.id, target.id)).toMatchObject({
      column_id: target.id,
      position: 1,
    });
    expect((await backend.getCard(b.id)).position).toBe(0);
  });

  it("reports who holds the lock, and lets the holder take it again", async () => {
    const card = await backend.createCard({ column_id: column.id, content: "a" });
    await backend.acquireCardLock(card.id, "owner");
    await expect(backend.acquireCardLock(card.id, "other")).rejects.toThrow(
      "Card is locked by owner",
    );
    expect((await backend.acquireCardLock(card.id, "owner")).locked_by).toBe("owner");
  });

  it("refuses to restore a card that is not deleted", async () => {
    const card = await backend.createCard({ column_id: column.id, content: "" });
    await expect(backend.restoreCard(card.id)).rejects.toThrow("Card is not deleted");
  });

  it("puts no card into a deleted column", async () => {
    const target = await backend.createColumn({ deck_id: deck.id });
    const card = await backend.createCard({ column_id: column.id, content: "a" });
    const trashed = await backend.createCard({ column_id: target.id, content: "b" });
    await backend.deleteCard(trashed.id);
    await backend.deleteColumn(target.id);

    const attempts = [
      backend.createCard({ column_id: target.id, content: "c" }),
      backend.moveCardToColumn(card.id, target.id),
      backend.restoreCard(trashed.id),
    ];
    for (const attempt of attempts) await expect(attempt).rejects.toThrow("Column is deleted");
    expect(await backend.getCardsByColumn(target.id)).toEqual([]);
    expect((await backend.getCard(card.id)).column_id).toBe(column.id);

    await backend.restoreColumn(target.id);
    expect((await backend.restoreCard(trashed.id)).deleted_at).toBeNull();
  });

  it("stores timestamps as ISO 8601 with milliseconds", async () => {
    const card = await backend.createCard({ column_id: column.id, content: "a" });
    expect(card.updated_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });
});

describe("Web backend tags and settings", () => {
  it("suggests tags of live cards by prefix", async () => {
    await backend.createCard({ column_id: column.id, content: "#alpha #alto #beta" });
    const deleted = await backend.createCard({ column_id: column.id, content: "#album" });
    await backend.deleteCard(deleted.id);
    const names = (await backend.getTagSuggestions(deck.id, "al")).map((tag) => tag.name);
    expect(names).toEqual(["alpha", "alto"]);
  });

  it("returns null for an unset key and overwrites a set one", async () => {
    expect(await backend.getSettings("k")).toBeNull();
    await backend.setSettings("k", "1");
    await backend.setSettings("k", "2");
    expect(await backend.getSettings("k")).toBe("2");
  });

  it("has no MCP config", async () => {
    expect(await backend.generateMcpConfig()).toBeNull();
  });
});

describe("Web backend getDeckSnapshot", () => {
  it("equals the separate reads", async () => {
    const deck = await backend.createDeck({ name: "Deck" });
    const [first, second] = [
      await backend.createColumn({ deck_id: deck.id }),
      await backend.createColumn({ deck_id: deck.id }),
    ];
    await backend.createCard({ column_id: first.id, content: "a #tag" });
    expect(await backend.getDeckSnapshot(deck.id)).toEqual({
      columns: await backend.getColumnsByDeck(deck.id),
      cardsByColumn: { [first.id]: await backend.getCardsByColumn(first.id), [second.id]: [] },
      tags: await backend.getTagsByDeck(deck.id),
    });
  });
});

describe("Web backend mergeSettings", () => {
  const merge = (...changes: { path: string[]; value?: unknown }[]) =>
    backend.mergeSettings!("app", changes);
  const stored = async () => JSON.parse((await backend.getSettings("app"))!);

  it("changes only what is named", async () => {
    await backend.setSettings("app", JSON.stringify({ a: 1, map: { x: "1", y: "2" }, future: [1] }));
    await merge({ path: ["a"], value: 2 }, { path: ["map", "x"], value: null });
    await merge({ path: ["map", "y"] }, { path: ["map", "z"], value: "3" });
    expect(await stored()).toEqual({ a: 2, map: { x: null, z: "3" }, future: [1] });
  });

  it("skips a change if the value is no longer the expected one", async () => {
    await backend.setSettings("app", JSON.stringify({ a: 1, b: { x: 1 } }));
    await backend.mergeSettings!("app", [
      { path: ["a"], value: 2, expected: 0 },
      { path: ["b"], value: {}, expected: { x: 1 } },
      { path: ["c"], value: 3, expected: undefined },
      { path: ["b", "x"], value: 4, expected: undefined },
    ]);
    expect(await stored()).toEqual({ a: 1, b: {}, c: 3 });
  });

  it.each([null, "{ not json", "[1]", "null"])("starts anew from %s", async (value) => {
    if (value !== null) await backend.setSettings("app", value);
    await merge({ path: ["map", "x"], value: "1" }, { path: ["a"], value: true });
    expect(await stored()).toEqual({ map: { x: "1" }, a: true });
  });
});
