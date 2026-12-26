import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequestHandler, createWorkerHandler } from "./db-host";
import type {
  DatabaseRequest,
  DatabaseResponse,
  WorkerInput,
  WorkerOutput,
} from "./db-protocol";
import { openMemoryDatabase } from "./sqlite-open";
import { openWebBackend } from "./web-backend";
import { webDatabaseStatus } from "./web-database-status.svelte";
import { WorkerClient } from "./worker-client";

/** A Worker that records requests and answers only when told to. */
class FakeWorker extends EventTarget {
  readonly requests: DatabaseRequest[] = [];

  postMessage(message: DatabaseRequest) {
    this.requests.push(structuredClone(message));
  }

  answer(response: DatabaseResponse) {
    this.dispatchEvent(new MessageEvent("message", { data: response }));
  }

  crash(message: string) {
    this.dispatchEvent(new ErrorEvent("error", { message }));
  }
}

function connect() {
  const worker = new FakeWorker();
  return { worker, client: new WorkerClient(worker as unknown as Worker) };
}

afterEach(() => vi.unstubAllGlobals());

describe("WorkerClient", () => {
  it("matches answers to requests whatever order they arrive in", async () => {
    const { worker, client } = connect();
    const first = client.send({ type: "call", operation: "getSettings", args: ["a"] });
    const second = client.send({ type: "call", operation: "getSettings", args: ["b"] });
    const [a, b] = worker.requests;
    worker.answer({ id: "unknown", ok: true, value: "ignored" });
    worker.answer({ id: b.id, ok: true, value: "B" });
    worker.answer({ id: a.id, ok: true, value: "A" });
    expect(await Promise.all([first, second])).toEqual(["A", "B"]);
  });

  it("rejects with the original error name and message", async () => {
    const { worker, client } = connect();
    const result = client.send({ type: "open" });
    worker.answer({
      id: worker.requests[0].id,
      ok: false,
      error: { name: "SQLite3Error", message: "disk I/O error" },
    });
    await expect(result).rejects.toMatchObject({
      name: "SQLite3Error",
      message: "disk I/O error",
    });
  });

  it("fails pending and later requests when the Worker cannot start", async () => {
    const { worker, client } = connect();
    const pending = client.send({ type: "open" });
    worker.crash("");
    const message = "Failed to start the database worker: script could not be loaded";
    await expect(pending).rejects.toThrow(message);
    await expect(client.send({ type: "open" })).rejects.toThrow(message);
  });

  it("keeps waiting for answers after an error in a running Worker", async () => {
    const { worker, client } = connect();
    const opened = client.send({ type: "open" });
    worker.answer({ id: worker.requests[0].id, ok: true, value: undefined });
    await opened;
    const read = client.send({ type: "call", operation: "getSettings", args: ["a"] });
    worker.crash("unrelated");
    worker.answer({ id: worker.requests[1].id, ok: true, value: "A" });
    expect(await read).toBe("A");
  });

  it("rejects arguments that cannot be sent", async () => {
    const { client } = connect();
    await expect(
      client.send({ type: "call", operation: "getSettings", args: [() => {}] }),
    ).rejects.toThrow();
  });
});

describe("request handler", () => {
  it("answers every request with the reason the database did not open", async () => {
    const open = vi.fn().mockRejectedValue(new TypeError("no wasm"));
    const handle = createRequestHandler(open);
    const error = { name: "TypeError", message: "no wasm" };
    expect(await handle({ id: "1", type: "open" })).toEqual({ id: "1", ok: false, error });
    expect(
      await handle({ id: "2", type: "call", operation: "getAllDecks", args: [] }),
    ).toEqual({ id: "2", ok: false, error });
    expect(open).toHaveBeenCalledOnce();
  });

  it("carries a thrown value that is not an Error as its text", async () => {
    const handle = createRequestHandler(() => Promise.reject("plain"));
    expect(await handle({ id: "1", type: "open" })).toEqual({
      id: "1",
      ok: false,
      error: { name: "Error", message: "plain" },
    });
  });
});

describe("openWebBackend", () => {
  const saved = { persistent: true, blocked: null, openFailure: null, outdated: null };

  /** A Worker that answers from this process with a database in memory. With
   * `answer`, it claims to save and leaves the answers to that. Returns what
   * it is sent. */
  function stubWorker(answer?: (request: DatabaseRequest) => DatabaseResponse | null) {
    const input: WorkerInput[] = [];
    class LocalWorker extends EventTarget {
      private readonly handle = createWorkerHandler((message) => this.receive(message));

      receive(message: WorkerOutput) {
        this.dispatchEvent(new MessageEvent("message", { data: structuredClone(message) }));
      }

      postMessage(message: WorkerInput) {
        input.push(structuredClone(message));
        if (!answer) this.handle(structuredClone(message));
        else if ("id" in message) this.reply(answer(message));
        else if (message.type === "start") this.reply({ type: "status", status: saved });
      }

      private reply(message: WorkerOutput | null) {
        if (message) queueMicrotask(() => this.receive(message));
      }
    }
    vi.stubGlobal("Worker", LocalWorker);
    return input;
  }

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    history.replaceState(null, "", "/");
    localStorage.clear();
    webDatabaseStatus.current = null;
    webDatabaseStatus.deckName = null;
  });

  it("opens the database in a Worker and serves calls from it", async () => {
    stubWorker();
    const backend = await openWebBackend();
    const deck = await backend.createDeck({ name: "Deck" });
    expect(await backend.getAllDecks()).toEqual([deck]);
    // jsdom has none of the storage APIs.
    expect(webDatabaseStatus.current?.persistent).toBe(false);
    expect(backend.isTemporary!()).toBe(true);
  });

  it.each([
    ["the browser", "/", "", "browser"],
    ["memory on request", "/?db=memory", "", "memory"],
    ["memory in the demo", "/", "1", "memory"],
  ])("stores in %s", async (_where, url, demo, storage) => {
    history.replaceState(null, "", url);
    vi.stubEnv("VITE_JOT_DECK_DEMO", demo);
    const input = stubWorker();
    await openWebBackend();
    expect(input).toContainEqual({ type: "start", storage, savedBefore: false });
  });

  it("remembers that notes were saved, unless they are in memory", async () => {
    await (stubWorker(), openWebBackend());
    let input = stubWorker();
    await openWebBackend();
    expect(input).toContainEqual({ type: "start", storage: "browser", savedBefore: false });

    vi.stubGlobal("navigator", { storage: { persist: async () => true } });
    await (stubWorker(({ id }) => ({ id, ok: true })), openWebBackend());
    input = stubWorker(({ id }) => ({ id, ok: true }));
    await openWebBackend();
    expect(input).toContainEqual({ type: "start", storage: "browser", savedBefore: true });
  });

  it("works where localStorage is not allowed", async () => {
    vi.stubGlobal("localStorage", undefined);
    vi.stubGlobal("navigator", { storage: { persist: async () => true } });
    const input = stubWorker(({ id }) => ({ id, ok: true }));
    await expect(openWebBackend()).resolves.toBeDefined();
    // Which is not to say that nothing was saved.
    expect(input).toContainEqual({ type: "start", storage: "browser", savedBefore: "unknown" });
    vi.unstubAllGlobals();
  });

  it("tells the Worker about its tab", async () => {
    webDatabaseStatus.deckName = "Before";
    const input = stubWorker();
    await openWebBackend();
    webDatabaseStatus.deckName = "Work";
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(input.filter(({ type }) => type === "tab")).toEqual([
      { type: "tab", visible: true, deckName: "Before" },
      { type: "tab", visible: true, deckName: "Work" },
      { type: "tab", visible: false, deckName: "Work" },
    ]);
  });

  it("asks for missed changes whenever the page is in use again", async () => {
    const input = stubWorker();
    await openWebBackend();
    const count = () => input.filter(({ type }) => type === "resume").length;
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
    expect(count()).toBe(0);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(count()).toBe(1);
    document.dispatchEvent(new Event("resume"));
    dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    expect(count()).toBe(3);
  });

  it("reports changes by other tabs, including those before anybody listened", async () => {
    let tell!: (message: WorkerOutput) => void;
    vi.stubGlobal("navigator", { storage: { persist: async () => true } });
    stubWorker(({ id }) => ({ id, ok: true }));
    const Stub = Worker as unknown as new () => { receive(message: WorkerOutput): void };
    vi.stubGlobal(
      "Worker",
      class extends Stub {
        constructor() {
          super();
          tell = (message) => this.receive(message);
        }
      },
    );
    const backend = await openWebBackend();
    const listener = vi.fn();
    const stop = backend.watchChanges!(listener);
    expect(listener).not.toHaveBeenCalled();
    tell({ type: "changed" });
    expect(listener).toHaveBeenCalledOnce();
    stop();
    tell({ type: "changed" });
    expect(listener).toHaveBeenCalledOnce();
    backend.watchChanges!(listener);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  const tryToLeave = () => !dispatchEvent(new Event("beforeunload", { cancelable: true }));

  it("asks before leaving while a write waits, if there is anything to lose", async () => {
    let answerNow = true;
    stubWorker(({ id }) => (answerNow ? { id, ok: true } : null));
    const persist = vi.fn(async () => true);
    vi.stubGlobal("navigator", { storage: { persist } });
    const backend = await openWebBackend();
    expect(persist).toHaveBeenCalledOnce();
    await backend.setSettings("key", "1");
    expect(tryToLeave()).toBe(false);

    answerNow = false;
    void backend.getSettings("key");
    expect(tryToLeave()).toBe(false);
    void backend.setSettings("key", "2");
    expect(tryToLeave()).toBe(true);
  });

  describe("a save that outlives its edit lock", () => {
    const expired = { name: "Error", message: "Card edit lock is not held" };
    const save = ["card", "gui:me", "text", "version"] as const;

    beforeEach(() => vi.stubGlobal("navigator", { storage: { persist: async () => true } }));

    async function saveAfter(waitMs: number, isTaken = false) {
      const operations: string[] = [];
      stubWorker((request) => {
        const { id } = request;
        if (request.type === "open") return { id, ok: true };
        operations.push(request.operation);
        if (operations.length > 1 && !isTaken) return { id, ok: true, value: "done" };
        vi.advanceTimersByTime(waitMs);
        return { id, ok: false, error: expired };
      });
      vi.useFakeTimers({ toFake: ["performance"] });
      const backend = await openWebBackend();
      const outcome = await backend
        .updateCardContentCasAndRelease(...save)
        .catch((error: Error) => error.message);
      return { operations, outcome };
    }

    it("takes the lock again and saves after a long wait", async () => {
      expect(await saveAfter(130_000)).toEqual({
        operations: [
          "updateCardContentCasAndRelease",
          "acquireCardLock",
          "updateCardContentCasAndRelease",
        ],
        outcome: "done",
      });
    });

    it("fails when someone else took the lock", async () => {
      expect(await saveAfter(130_000, true)).toEqual({
        operations: ["updateCardContentCasAndRelease", "acquireCardLock"],
        outcome: expired.message,
      });
    });

    it("fails at once when it did not wait", async () => {
      expect(await saveAfter(10)).toEqual({
        operations: ["updateCardContentCasAndRelease"],
        outcome: expired.message,
      });
    });
  });
});

describe("Worker entry", () => {
  it("posts an answer for each message", async () => {
    const scope = new EventTarget();
    const postMessage = vi.fn();
    vi.stubGlobal("addEventListener", scope.addEventListener.bind(scope));
    vi.stubGlobal("postMessage", postMessage);
    await import("./db-worker");

    for (const data of [
      { type: "start", storage: "memory" },
      { id: "1", type: "open" },
    ]) {
      scope.dispatchEvent(new MessageEvent("message", { data }));
    }
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({ id: "1", ok: true, value: undefined }),
    );
  });
});
