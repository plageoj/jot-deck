import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkerHandler, startSession } from "./db-host";
import type { WorkerInput, WorkerOutput } from "./db-protocol";
import * as cleanup from "./sqlite-cleanup";
import * as storage from "./sqlite-open";

const memoryStatus = { persistent: false, blocked: null, openFailure: null, outdated: null };
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("startSession", () => {
  it("closes a database it cannot use", async () => {
    const db = await storage.openMemoryDatabase();
    db.exec("PRAGMA user_version = 999");
    const close = vi.fn();
    expect(() => startSession({ db, close })).toThrow("newer version");
    expect(close).toHaveBeenCalledOnce();
  });

  it("opens the database even if expired items cannot be deleted", async () => {
    vi.spyOn(cleanup, "deleteExpired").mockImplementation(() => {
      throw new Error("disk full");
    });
    const session = startSession({ db: await storage.openMemoryDatabase(), close: vi.fn() });
    expect(session.execute("getAllDecks", [])).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("createWorkerHandler", () => {
  function startWorker(...messages: WorkerInput[]) {
    const posted: WorkerOutput[] = [];
    const handle = createWorkerHandler((message) => posted.push(message));
    for (const message of messages) handle(message);
    return posted;
  }

  it("answers from memory without looking at browser storage", async () => {
    const probe = vi.spyOn(storage, "canUseBrowserDatabase");
    const posted = startWorker(
      { type: "start", storage: "memory", savedBefore: false },
      { id: "1", type: "open" },
      { type: "tab", visible: false, deckName: null },
      { id: "2", type: "call", operation: "getAllDecks", args: [] },
    );
    await vi.waitFor(() => expect(posted).toHaveLength(3));
    expect(posted).toEqual([
      { type: "status", status: memoryStatus },
      { id: "1", ok: true, value: undefined },
      { id: "2", ok: true, value: [] },
    ]);
    expect(probe).not.toHaveBeenCalled();
  });

  it("falls back to memory where the browser cannot save", async () => {
    vi.spyOn(storage, "canUseBrowserDatabase").mockResolvedValue(false);
    const posted = startWorker({ type: "start", storage: "browser", savedBefore: false });
    await vi.waitFor(() => expect(posted).toEqual([{ type: "status", status: memoryStatus }]));
  });

  it.each([
    ["it cannot tell whether the browser can save", "canUseBrowserDatabase"],
    ["SQLite does not load", "loadSqlite"],
  ] as const)("fails the requests when %s", async (_, step) => {
    vi.spyOn(storage, "canUseBrowserDatabase").mockResolvedValue(true);
    vi.spyOn(storage, step).mockRejectedValue(new Error("no luck"));
    const posted = startWorker(
      { type: "start", storage: "browser", savedBefore: true },
      { type: "tab", visible: false, deckName: null },
      { id: "1", type: "open" },
    );
    const error = { name: "Error", message: "no luck" };
    await vi.waitFor(() => expect(posted).toEqual([{ id: "1", ok: false, error }]));
  });

  it("coordinates with other tabs where it can", async () => {
    vi.spyOn(storage, "canUseBrowserDatabase").mockResolvedValue(true);
    const close = vi.fn();
    vi.spyOn(storage, "openBrowserDatabase").mockImplementation(async () => ({
      db: await storage.openMemoryDatabase(),
      close,
    }));
    const channel = Object.assign(new EventTarget(), { postMessage: vi.fn() });
    vi.stubGlobal("BroadcastChannel", function () {
      return channel;
    });
    const request = vi.fn(async (_name: string, ...rest: unknown[]) =>
      (rest.at(-1) as () => unknown)(),
    );
    vi.stubGlobal("navigator", { locks: { request, query: async () => ({}) } });

    const posted = startWorker(
      { type: "tab", visible: true, deckName: "Work" },
      { type: "start", storage: "browser", savedBefore: false },
      { id: "1", type: "call", operation: "createDeck", args: [{ name: "Deck" }] },
      { type: "tab", visible: false, deckName: "Work" },
      { type: "resume" },
    );
    await vi.waitFor(() =>
      expect(posted).toEqual([
        { type: "status", status: { ...memoryStatus, persistent: true } },
        { id: "1", ok: true, value: expect.objectContaining({ name: "Deck" }) },
      ]),
    );
    expect(request.mock.calls.map(([name]) => name)).toContain("jot-deck:deck:Work");
    await vi.waitFor(() =>
      expect(channel.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "leader", visible: false }),
      ),
    );
    expect(channel.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "changed", revision: 1 }),
    );
  });
});
