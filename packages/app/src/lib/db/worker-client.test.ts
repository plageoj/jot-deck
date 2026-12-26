import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequestHandler } from "./db-host";
import type { DatabaseRequest, DatabaseResponse } from "./db-protocol";
import { openMemoryDatabase } from "./sqlite-open";
import { openWebBackend } from "./web-backend";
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
  it("opens the database in a Worker and serves calls from it", async () => {
    const handle = createRequestHandler(openMemoryDatabase);
    class LocalWorker extends FakeWorker {
      override postMessage(message: DatabaseRequest) {
        super.postMessage(message);
        void handle(message).then((response) => this.answer(response));
      }
    }
    vi.stubGlobal("Worker", LocalWorker);

    const backend = await openWebBackend();
    const deck = await backend.createDeck({ name: "Deck" });
    expect(await backend.getAllDecks()).toEqual([deck]);
  });
});

describe("Worker entry", () => {
  it("posts an answer for each message", async () => {
    const scope = new EventTarget();
    const postMessage = vi.fn();
    vi.stubGlobal("addEventListener", scope.addEventListener.bind(scope));
    vi.stubGlobal("postMessage", postMessage);
    await import("./db-worker");

    scope.dispatchEvent(new MessageEvent("message", { data: { id: "1", type: "open" } }));
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({ id: "1", ok: true, value: undefined }),
    );
  });
});
