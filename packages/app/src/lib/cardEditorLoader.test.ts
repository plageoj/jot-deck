import { describe, it, expect, vi } from "vitest";

// The first import of the chunk fails (e.g. a stale chunk after a redeploy);
// later ones succeed.
const chunk = vi.hoisted(() => ({ attempts: 0 }));
vi.mock("./components/CardEditor.svelte", () => {
  chunk.attempts++;
  if (chunk.attempts === 1) throw new Error("chunk load failed");
  return { default: "CardEditor" };
});

const { getLoadedCardEditor, loadCardEditor } = await import("./cardEditorLoader.ts");

describe("loadCardEditor", () => {
  it("retries after a failed import and hands the component over once loaded", async () => {
    await expect(loadCardEditor()).rejects.toThrow();
    expect(getLoadedCardEditor()).toBeNull();

    await expect(loadCardEditor()).resolves.toBe("CardEditor");
    expect(getLoadedCardEditor()).toBe("CardEditor");
    expect(chunk.attempts).toBe(2);
  });
});
