import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pool = {
  OpfsSAHPoolDb: vi.fn(),
  reserveMinimumCapacity: vi.fn(async () => 6),
  unpauseVfs: vi.fn(async () => pool),
  pauseVfs: vi.fn(),
};
const install = vi.fn(async (_options: Record<string, unknown>) => pool);
const init = vi.fn(async () => ({ installOpfsSAHPoolVfs: install }));

vi.mock("@sqlite.org/sqlite-wasm", () => ({
  default: () => init(),
}));

const busy = () => new DOMException("in use", "NoModificationAllowedError");
let module: typeof import("./sqlite-open");

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.clearAllMocks();
  pool.OpfsSAHPoolDb.mockImplementation(function (this: { close: () => void }) {
    this.close = vi.fn();
  });
  module = await import("./sqlite-open");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("waits until the tab that led before has let go of the files", async () => {
  install.mockRejectedValueOnce(busy()).mockRejectedValueOnce(busy());
  const opening = module.openBrowserDatabase();
  await vi.advanceTimersByTimeAsync(200);
  const { db } = await opening;

  expect(pool.OpfsSAHPoolDb).toHaveBeenCalledWith("/jot-deck.db");
  expect(db).toBeInstanceOf(pool.OpfsSAHPoolDb);
  // Without this option, every failed attempt would delete the saved database.
  expect(install).toHaveBeenCalledTimes(3);
  for (const [options] of install.mock.calls) {
    expect(options).toMatchObject({ preserveOnInitFailure: true });
  }
  expect(pool.reserveMinimumCapacity).toHaveBeenCalledWith(6);
});

it("releases the files on closing, and takes them again to open the next time", async () => {
  const first = await module.openBrowserDatabase();
  first.close();
  expect(first.db.close).toHaveBeenCalledBefore(pool.pauseVfs);
  await module.openBrowserDatabase();
  expect(install).toHaveBeenCalledOnce();
  expect(pool.unpauseVfs).toHaveBeenCalledOnce();
});

it("gives up after a while", async () => {
  install.mockImplementation(() => Promise.reject(busy()));
  const opening = expect(module.openBrowserDatabase()).rejects.toThrow("in use");
  await vi.advanceTimersByTimeAsync(6_000);
  await opening;
  install.mockImplementation(async () => pool);
});

it("releases the files when the database in them does not open", async () => {
  pool.OpfsSAHPoolDb.mockImplementation(function () {
    throw new Error("not a database");
  });
  await expect(module.openBrowserDatabase()).rejects.toThrow("not a database");
  expect(pool.pauseVfs).toHaveBeenCalledOnce();
});

it("releases the files when it cannot make room in them", async () => {
  pool.reserveMinimumCapacity.mockRejectedValue(new DOMException("full", "QuotaExceededError"));
  const opening = expect(module.openBrowserDatabase()).rejects.toThrow("full");
  await vi.advanceTimersByTimeAsync(6_000);
  await opening;
  expect(pool.pauseVfs).toHaveBeenCalledOnce();
  pool.reserveMinimumCapacity.mockResolvedValue(6);
});

it("can load SQLite after a failure to", async () => {
  init.mockRejectedValueOnce(new Error("offline"));
  await expect(module.loadSqlite()).rejects.toThrow("offline");
  await expect(module.loadSqlite()).resolves.toBeDefined();
  await module.loadSqlite();
  expect(init).toHaveBeenCalledTimes(2);
});

describe("canUseBrowserDatabase", () => {
  const notFound = () => new DOMException("missing", "NotFoundError");

  function stubStorage(overrides: Record<string, unknown> = {}) {
    const close = vi.fn();
    const file = { createSyncAccessHandle: async () => ({ close }) };
    const root = {
      getDirectoryHandle: vi.fn(() => Promise.reject(notFound())),
      getFileHandle: vi.fn(async () => file),
      removeEntry: vi.fn(async () => {}),
      ...overrides,
    };
    vi.stubGlobal("BroadcastChannel", class {});
    vi.stubGlobal("navigator", { locks: {}, storage: { getDirectory: async () => root } });
    return { root, close };
  }
  const failOpening = (error: Error) => ({
    getFileHandle: async () => ({ createSyncAccessHandle: () => Promise.reject(error) }),
  });

  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("accepts storage where files can be opened", async () => {
    const { root, close } = stubStorage();
    expect(await module.canUseBrowserDatabase(false)).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(root.removeEntry).toHaveBeenCalledOnce();
  });

  it("accepts storage even if the test file stays behind", async () => {
    stubStorage({ removeEntry: () => Promise.reject(new Error("busy")) });
    expect(await module.canUseBrowserDatabase(false)).toBe(true);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does not test the storage when it holds a database", async () => {
    const { root } = stubStorage({ getDirectoryHandle: vi.fn(async () => ({})) });
    expect(await module.canUseBrowserDatabase(true)).toBe(true);
    expect(root.getFileHandle).not.toHaveBeenCalled();
  });

  const unsupported: [string, () => void][] = [
    ["Web Locks", () => vi.stubGlobal("navigator", {})],
    ["BroadcastChannel", () => vi.stubGlobal("BroadcastChannel", undefined)],
    ["OPFS", () => vi.stubGlobal("navigator", { locks: {}, storage: {} })],
    ["synchronous access", () => stubStorage({ getFileHandle: async () => ({}) })],
    ["permission", () => stubStorage(failOpening(new DOMException("denied", "SecurityError")))],
  ];
  it.each(unsupported)("does without storage where there is no %s", async (_, stub) => {
    stubStorage();
    stub();
    expect(await module.canUseBrowserDatabase(false)).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
  });

  it.each(unsupported)("rejects without %s if notes were saved before", async (_, stub) => {
    stubStorage();
    stub();
    await expect(module.canUseBrowserDatabase(true)).rejects.toThrow("access to your saved notes");
  });

  it.each(unsupported)("rejects without %s if that is unknown", async (_, stub) => {
    stubStorage();
    stub();
    await expect(module.canUseBrowserDatabase("unknown")).rejects.toThrow("access to its storage");
  });

  it("accepts working storage whatever is known about it", async () => {
    stubStorage();
    expect(await module.canUseBrowserDatabase("unknown")).toBe(true);
  });

  it.each([
    ["opening a file", failOpening(new DOMException("full", "QuotaExceededError"))],
    [
      "looking for the database",
      { getDirectoryHandle: () => Promise.reject(new DOMException("?", "UnknownError")) },
    ],
  ])("rejects when %s fails for another reason", async (_, overrides) => {
    stubStorage(overrides);
    await expect(module.canUseBrowserDatabase(false)).rejects.toThrow();
  });
});
