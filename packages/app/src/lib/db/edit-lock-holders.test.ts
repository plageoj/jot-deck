import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Card } from "../types";
import { createInProcessBackend } from "./__fixtures__/inProcessBackend";
import { registerEditLockHolders, type EditLockHolders } from "./edit-lock-holders";
import type { DatabaseBackend } from "./types";

/** Web Locks as far as they are used here: each is granted and kept. */
function createLocks() {
  const names = new Set<string>();
  const locks = {
    request: async (name: string, callback: () => Promise<unknown>) => {
      names.add(name);
      await callback();
    },
    query: vi.fn(async () => ({ held: [...names].map((name) => ({ name })) })),
  };
  return { locks: locks as unknown as LockManager, query: locks.query, names };
}

let env: ReturnType<typeof createLocks>;
let own: EditLockHolders;
let closed: string;
let open: string;

beforeEach(async () => {
  env = createLocks();
  own = await registerEditLockHolders(env.locks);
  const before = new Set(env.names);
  closed = (await registerEditLockHolders(env.locks)).create();
  for (const name of env.names) if (!before.has(name)) env.names.delete(name);
  open = (await registerEditLockHolders(env.locks)).create();
});

describe("isGone", () => {
  it("is true only for a tab that was closed", async () => {
    expect(await own.isGone(closed)).toBe(true);
    expect(await own.isGone(open)).toBe(false);
    expect(await own.isGone(own.create())).toBe(false);
  });

  it("is false for names that do not tell their tab", async () => {
    expect(await own.isGone(`gui:${crypto.randomUUID()}`)).toBe(false);
    expect(await own.isGone("reporter:x")).toBe(false);
  });

  it("is false if the answer lacks even this tab", async () => {
    env.query.mockResolvedValue({ held: [] });
    expect(await own.isGone(closed)).toBe(false);
  });
});

describe("a card locked by another tab", () => {
  let backend: DatabaseBackend;
  let card: Card;

  beforeEach(async () => {
    backend = createInProcessBackend(own);
    const deck = await backend.createDeck({ name: "Deck" });
    const column = await backend.createColumn({ deck_id: deck.id, name: "Inbox" });
    card = await backend.createCard({ column_id: column.id, content: "before" });
  });

  it("can be used at once if that tab is closed", async () => {
    await backend.acquireCardLock(card.id, closed);
    const holder = backend.createLockHolder!();
    expect((await backend.acquireCardLock(card.id, holder)).locked_by).toBe(holder);
    await backend.releaseCardLock(card.id, holder);

    await backend.acquireCardLock(card.id, closed);
    const replaced = await backend.replaceCardContent(card.id, "before", "after");
    expect(replaced).toMatchObject({ status: "applied", card: { content: "after" } });

    await backend.acquireCardLock(card.id, closed);
    expect(await backend.deleteCardUnlessLocked(card.id)).toBe("deleted");
  });

  it("stays locked while that tab is open", async () => {
    await backend.acquireCardLock(card.id, open);
    await expect(backend.acquireCardLock(card.id, own.create())).rejects.toThrow("Card is locked");
    expect((await backend.replaceCardContent(card.id, "before", "after")).status).toBe("locked");
    expect(await backend.deleteCardUnlessLocked(card.id)).toBe("locked");
    expect((await backend.getCard(card.id)).locked_by).toBe(open);
  });

  it("stays locked, for the original reason, if the browser does not tell", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    env.query.mockRejectedValue(new Error("no answer"));
    await backend.acquireCardLock(card.id, closed);
    await expect(backend.acquireCardLock(card.id, own.create())).rejects.toThrow("Card is locked");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("spares a lock that a third tab takes in the meantime", async () => {
    await backend.acquireCardLock(card.id, closed);
    const answer = await env.query();
    env.query.mockImplementationOnce(async () => {
      await backend.releaseCardLock(card.id, closed);
      await backend.acquireCardLock(card.id, open);
      return answer;
    });
    await expect(backend.acquireCardLock(card.id, own.create())).rejects.toThrow("Card is locked");
    expect((await backend.getCard(card.id)).locked_by).toBe(open);
  });
});
