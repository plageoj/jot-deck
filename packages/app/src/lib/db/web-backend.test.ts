import { describe, it, expect, vi } from "vitest";
import type { ReporterConfig } from "../types";
import { createInProcessBackend } from "./__fixtures__/inProcessBackend";

// The browser backend cannot spawn child processes, so the Reporter surface is
// deliberately inert there (007-reporter-protocol.md): reads answer empty so the
// UI renders an empty list rather than an error, writes reject with a reason.
describe("Web backend reporter surface", () => {
  const backend = createInProcessBackend();
  const config = {} as ReporterConfig;

  it("has an empty activity and nothing to restore", async () => {
    expect(await backend.listActivity("deck", null, 10)).toEqual({ changes: [], labels: {}, has_more: false });
    await expect(backend.restoreChanges(["change"])).rejects.toThrow("desktop app");
    await expect(backend.applyRestoreSteps([])).rejects.toThrow("desktop app");
  });

  it("reports no registered or running reporters", async () => {
    expect(await backend.listReporters()).toEqual([]);
    expect(await backend.listRunningReporters()).toEqual([]);
  });

  it.each([
    ["addReporter", () => backend.addReporter(config)],
    ["updateReporter", () => backend.updateReporter(config)],
    ["removeReporter", () => backend.removeReporter("reporter")],
    ["startReporter", () => backend.startReporter("reporter")],
    ["stopReporter", () => backend.stopReporter("reporter")],
  ])("%s rejects as desktop-only", async (_name, call) => {
    await expect(call()).rejects.toThrow(
      "Reporters are only available in the desktop app.",
    );
  });
});

describe("Web backend GUI card edit surface", () => {
  it("locks, lease-aware CAS-updates, and atomically releases a card", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({
      deck_id: deck.id,
      name: "Inbox",
    });
    const card = await backend.createCard({
      column_id: column.id,
      content: "before #old",
    });

    const locked = await backend.acquireCardLock(card.id, "user");
    expect(locked.locked_by).toBe("user");

    // :w saves under the lease and keeps it.
    const saved = await backend.updateCardContentCasOwned(
      card.id,
      "user",
      "middle #mid",
      locked.updated_at,
    );
    expect(saved.content).toBe("middle #mid");
    expect(saved.locked_by).toBe("user");

    // :wq saves and releases in one write.
    const updated = await backend.updateCardContentCasAndRelease(
      card.id,
      "user",
      "after #new",
      saved.updated_at,
    );
    expect(updated.content).toBe("after #new");
    expect(updated.locked_by).toBeNull();
    expect(updated.locked_at).toBeNull();
    // Tags follow the content inside the same transaction.
    expect((await backend.getTagsByDeck(deck.id)).map((tag) => tag.name)).toEqual(["new"]);
  });

  it("rejects an unowned CAS update while the card is locked, naming the lock over a stale version", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const card = await backend.createCard({ column_id: column.id, content: "before" });
    await backend.acquireCardLock(card.id, "owner");

    await expect(
      backend.updateCardContentCas(card.id, "after", card.updated_at),
    ).rejects.toThrow("Card is locked by owner");
    await expect(
      backend.updateCardContentCas(card.id, "after", "stale-version"),
    ).rejects.toThrow("Card is locked by owner");
    expect((await backend.getCard(card.id)).content).toBe("before");

    await backend.releaseCardLock(card.id, "owner");
    await expect(
      backend.updateCardContentCas(card.id, "after", "stale-version"),
    ).rejects.toThrow("Card was modified since it was read");
    const updated = await backend.updateCardContentCas(card.id, "after", card.updated_at);
    expect(updated.content).toBe("after");
  });

  it("allows an unowned CAS update once the lease has expired", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const card = await backend.createCard({ column_id: column.id, content: "before" });
    await backend.acquireCardLock(card.id, "owner");

    const later = Date.now() + 121_000;
    vi.useFakeTimers({ toFake: ["Date"], now: later });
    try {
      const updated = await backend.updateCardContentCas(card.id, "after", card.updated_at);
      expect(updated.content).toBe("after");
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects an unowned CAS update of a soft-deleted card", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const card = await backend.createCard({ column_id: column.id, content: "before" });
    await backend.deleteCard(card.id);
    const deleted = await backend.getCard(card.id);

    await expect(
      backend.updateCardContentCas(card.id, "after", deleted.updated_at),
    ).rejects.toThrow("Cannot update deleted card");
    expect((await backend.getCard(card.id)).content).toBe("before");
  });

  it("replaces content after a move and score change, but not after another edit", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const card = await backend.createCard({ column_id: column.id, content: "after #new" });
    await backend.createCard({ column_id: column.id, content: "other" });
    await backend.moveCard(card.id, 1);
    await backend.updateCardScore(card.id, 1);

    const applied = await backend.replaceCardContent(card.id, "after #new", "before #old");
    expect(applied).toMatchObject({
      status: "applied",
      card: { content: "before #old", position: 1, score: 1 },
    });
    expect((await backend.getTagsByDeck(deck.id)).map((tag) => tag.name)).toEqual(["old"]);

    const changed = await backend.replaceCardContent(card.id, "after #new", "overwrite");
    expect(changed).toMatchObject({ status: "changed", card: { content: "before #old" } });
    expect((await backend.getCard(card.id)).content).toBe("before #old");
  });

  it("refuses a conditional replace and delete until the live lock is released", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const card = await backend.createCard({ column_id: column.id, content: "before" });
    await backend.acquireCardLock(card.id, "owner");

    expect((await backend.replaceCardContent(card.id, "before", "after")).status).toBe("locked");
    expect(await backend.deleteCardUnlessLocked(card.id)).toBe("locked");
    expect(await backend.getCard(card.id)).toMatchObject({ content: "before", deleted_at: null });

    await backend.releaseCardLock(card.id, "owner");
    expect((await backend.replaceCardContent(card.id, "before", "after")).status).toBe("applied");
    expect(await backend.deleteCardUnlessLocked(card.id)).toBe("deleted");
    expect((await backend.replaceCardContent(card.id, "after", "x")).status).toBe("deleted");
    expect(await backend.deleteCardUnlessLocked(card.id)).toBe("already_deleted");
  });

  it("does not delete a card whose lock was requested just before the delete", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const card = await backend.createCard({ column_id: column.id, content: "before" });

    // Neither call waits for the other: requests run whole, in arrival order.
    const [, deletion] = await Promise.all([
      backend.acquireCardLock(card.id, "owner"),
      backend.deleteCardUnlessLocked(card.id),
    ]);

    expect(deletion).toBe("locked");
    expect((await backend.getCard(card.id)).deleted_at).toBeNull();
  });

  it("does not let a non-owner save or release another editor's lease", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const card = await backend.createCard({ column_id: column.id, content: "before" });
    const locked = await backend.acquireCardLock(card.id, "owner");

    await expect(
      backend.updateCardContentCasOwned(card.id, "other", "after", locked.updated_at),
    ).rejects.toThrow("Card edit lock is not held");
    await backend.releaseCardLock(card.id, "other");

    const unchanged = await backend.getCard(card.id);
    expect(unchanged.content).toBe("before");
    expect(unchanged.locked_by).toBe("owner");
  });

  it("discards an owned blank card and compacts positions", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const empty = await backend.createCard({ column_id: column.id, content: " " });
    const after = await backend.createCard({ column_id: column.id, content: "after" });
    await backend.acquireCardLock(empty.id, "owner");

    await backend.discardEmptyCard(empty.id, "owner");

    const cards = await backend.getCardsByColumn(column.id);
    expect(cards.map((c) => [c.id, c.position])).toEqual([[after.id, 0]]);
    expect(await backend.getDeletedCards(deck.id)).toEqual([]);
  });

  it("refuses to discard a card with content, another owner, or an expired lease", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    const filled = await backend.createCard({ column_id: column.id, content: "keep" });
    await backend.acquireCardLock(filled.id, "owner");
    await expect(backend.discardEmptyCard(filled.id, "owner")).rejects.toThrow(
      "Cannot discard a card with content",
    );

    const empty = await backend.createCard({ column_id: column.id, content: "" });
    await backend.acquireCardLock(empty.id, "other");
    await expect(backend.discardEmptyCard(empty.id, "owner")).rejects.toThrow(
      "Card edit lock is not held",
    );

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 121_000);
      await expect(backend.discardEmptyCard(empty.id, "other")).rejects.toThrow(
        "Card edit lock is not held",
      );
    } finally {
      vi.useRealTimers();
    }

    expect(await backend.getCardsByColumn(column.id)).toHaveLength(2);
  });

  it("rejects a stale owned CAS update without changing the card", async () => {
    const backend = createInProcessBackend();
    const deck = await backend.createDeck({ name: "Test deck" });
    const column = await backend.createColumn({
      deck_id: deck.id,
      name: "Inbox",
    });
    const card = await backend.createCard({
      column_id: column.id,
      content: "before",
    });

    await backend.acquireCardLock(card.id, "owner");

    await expect(
      backend.updateCardContentCasOwned(card.id, "owner", "after", "stale-version"),
    ).rejects.toThrow("Card edit lock is not held, has expired, or the card was modified");
    const unchanged = await backend.getCard(card.id);
    expect(unchanged.content).toBe("before");
    expect(unchanged.locked_by).toBe("owner");
  });
});
