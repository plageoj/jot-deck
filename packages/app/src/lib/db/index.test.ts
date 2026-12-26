import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDatabase, resetDatabase } from "./index";
import { TauriBackend } from "./tauri-backend";
import { openWebBackend } from "./web-backend";

vi.mock("./web-backend", () => ({ openWebBackend: vi.fn() }));

beforeEach(() => {
  resetDatabase();
  vi.mocked(openWebBackend).mockReset();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("opens the web backend once in a browser", async () => {
  const webBackend = {} as Awaited<ReturnType<typeof openWebBackend>>;
  vi.mocked(openWebBackend).mockResolvedValue(webBackend);

  const [first, second] = await Promise.all([getDatabase(), getDatabase()]);

  expect(first).toBe(webBackend);
  expect(second).toBe(webBackend);
  expect(await getDatabase()).toBe(webBackend);
  expect(openWebBackend).toHaveBeenCalledOnce();
});

it("never starts the web backend in the desktop app", async () => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});

  expect(await getDatabase()).toBeInstanceOf(TauriBackend);
  expect(openWebBackend).not.toHaveBeenCalled();
});
