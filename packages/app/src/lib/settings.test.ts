import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  FONT_SIZE_MAX,
  LINE_HEIGHT_MIN,
  SETTINGS_DB_KEY,
  SettingsStore,
  deserializeSettings,
} from "./settings.svelte";
import type { DatabaseBackend } from "./db";
import { createInProcessBackend } from "./db/__fixtures__/inProcessBackend";
import { DEFAULT_KEYBINDINGS, setKeybindingOverrides, signatureOf } from "./keybindings";

/**
 * Minimal in-memory backend stub. Only the settings methods are exercised by
 * the SettingsStore — the rest throw to fail loudly if accidentally invoked.
 */
function makeBackend(): {
  backend: DatabaseBackend;
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  const reject = () => {
    throw new Error("not implemented in stub");
  };
  const backend = {
    getAllDecks: reject,
    getDeck: reject,
    createDeck: reject,
    updateDeck: reject,
    deleteDeck: reject,
    getColumnsByDeck: reject,
    getColumn: reject,
    createColumn: reject,
    updateColumn: reject,
    moveColumn: reject,
    deleteColumn: reject,
    restoreColumn: reject,
    getDeletedColumns: reject,
    getCardsByColumn: reject,
    getCard: reject,
    createCard: reject,
    replaceCardContent: reject,
    updateCardScore: reject,
    moveCardToColumn: reject,
    moveCard: reject,
    deleteCard: reject,
    deleteCardUnlessLocked: reject,
    discardEmptyCard: reject,
    restoreCard: reject,
    getDeletedCards: reject,
    getTagsByDeck: reject,
    getCardsByTag: reject,
    getTagSuggestions: reject,
    async getSettings(key: string) {
      return store.get(key) ?? null;
    },
    async setSettings(key: string, value: string) {
      store.set(key, value);
    },
  } as unknown as DatabaseBackend;

  return { backend, store };
}

describe("deserializeSettings", () => {
  it("returns defaults for null", () => {
    expect(deserializeSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it("returns defaults for malformed JSON", () => {
    expect(deserializeSettings("not json")).toEqual(DEFAULT_SETTINGS);
  });

  it("clamps out-of-range numerics", () => {
    const raw = JSON.stringify({ fontSize: 999, lineHeight: -1 });
    const result = deserializeSettings(raw);
    expect(result.fontSize).toBe(FONT_SIZE_MAX);
    expect(result.lineHeight).toBe(LINE_HEIGHT_MIN);
  });

  it("falls back to auto for unknown theme values", () => {
    expect(deserializeSettings(JSON.stringify({ theme: "neon" })).theme).toBe(
      "auto",
    );
  });

  it("defaults keybindingOverrides to an empty object", () => {
    expect(deserializeSettings(null).keybindingOverrides).toEqual({});
    expect(
      deserializeSettings(JSON.stringify({ keybindingOverrides: "nope" }))
        .keybindingOverrides,
    ).toEqual({});
  });

  it("keeps only string|null keybinding override values", () => {
    const raw = JSON.stringify({
      keybindingOverrides: { a: "x", b: null, c: 42, d: { nested: true } },
    });
    expect(deserializeSettings(raw).keybindingOverrides).toEqual({
      a: "x",
      b: null,
    });
  });

  describe("renamed default binding signatures", () => {
    const appendSignature = signatureOf(
      DEFAULT_KEYBINDINGS.find((b) => b.action === "startEditAtEnd" && b.sequence === "a")!,
    );

    it("carries a remapped `a` override over to startEditAtEnd", () => {
      const raw = JSON.stringify({ keybindingOverrides: { "startEdit card a": "e" } });
      expect(deserializeSettings(raw).keybindingOverrides).toEqual({ [appendSignature]: "e" });
    });

    it("keeps a disabled `a` binding disabled", () => {
      const raw = JSON.stringify({ keybindingOverrides: { "startEdit card a": null } });
      expect(deserializeSettings(raw).keybindingOverrides).toEqual({ [appendSignature]: null });
    });

    it("prefers an override already saved under the new signature", () => {
      const raw = JSON.stringify({
        keybindingOverrides: { "startEdit card a": "e", [appendSignature]: "x" },
      });
      expect(deserializeSettings(raw).keybindingOverrides).toEqual({ [appendSignature]: "x" });
    });
  });

  it("keeps saved tutorial progress and drops malformed fields", () => {
    const tutorial = { prompted: true, completed: false, lastStep: 4, version: 1 };
    expect(deserializeSettings(JSON.stringify({ tutorial })).tutorial).toEqual(tutorial);
    for (const broken of ["nope", null, { prompted: "yes", lastStep: -1, version: 1.5 }]) {
      expect(deserializeSettings(JSON.stringify({ tutorial: broken })).tutorial).toEqual(
        DEFAULT_SETTINGS.tutorial,
      );
    }
  });

  it("defaults customKeybindings to an empty array", () => {
    expect(deserializeSettings(null).customKeybindings).toEqual([]);
    expect(
      deserializeSettings(JSON.stringify({ customKeybindings: "nope" }))
        .customKeybindings,
    ).toEqual([]);
  });

  it("drops malformed custom keybindings and keeps well-formed ones", () => {
    const raw = JSON.stringify({
      customKeybindings: [
        { sequence: "z", action: "undo", modes: ["card"], description: "Undo" },
        { sequence: "", action: "undo", modes: ["card"] }, // empty sequence
        { sequence: "q", action: "undo", modes: ["bogus"] }, // no valid modes
        { sequence: "w", modes: ["card"] }, // missing action
        "not an object",
      ],
    });
    const result = deserializeSettings(raw).customKeybindings;
    expect(result).toEqual([
      { sequence: "z", action: "undo", modes: ["card"], description: "Undo" },
    ]);
  });

  it("falls back description to the action when omitted", () => {
    const raw = JSON.stringify({
      customKeybindings: [{ sequence: "z", action: "undo", modes: ["card"] }],
    });
    expect(deserializeSettings(raw).customKeybindings[0].description).toBe(
      "undo",
    );
  });
});

describe("SettingsStore (DB-backed)", () => {
  let stub: ReturnType<typeof makeBackend>;
  let store: SettingsStore;

  beforeEach(() => {
    stub = makeBackend();
    store = new SettingsStore(async () => stub.backend);
  });

  it("hydrates defaults when nothing is persisted", async () => {
    await store.load();
    expect(store.state).toEqual(DEFAULT_SETTINGS);
    expect(store.loaded).toBe(true);
  });

  it("persists updates to the backend under SETTINGS_DB_KEY", async () => {
    await store.load();
    store.update("theme", "light");
    store.update("fontSize", 18);
    await store.persist();

    const raw = stub.store.get(SETTINGS_DB_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!);
    expect(parsed.theme).toBe("light");
    expect(parsed.fontSize).toBe(18);
  });

  it.each([
    ["dark", false, "light"],
    ["light", false, "dark"],
    ["auto", true, "light"],
    ["auto", false, "dark"],
  ] as const)(
    "toggleTheme from %s (OS dark: %s) switches to %s and persists",
    async (from, osDark, to) => {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: osDark && query === "(prefers-color-scheme: dark)",
      }));
      await store.load();
      store.update("theme", from);
      store.toggleTheme();
      await store.persist();

      expect(store.state.theme).toBe(to);
      expect(JSON.parse(stub.store.get(SETTINGS_DB_KEY)!).theme).toBe(to);
      vi.unstubAllGlobals();
    },
  );

  it("shortcutLabel shows the effective key and follows remaps", async () => {
    await store.load();
    expect(store.shortcutLabel("renameDeck")).toBe("R");

    const deleteColumn = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "deleteColumn" && b.sequence === "dd",
    )!;
    store.setKeybindingOverride(signatureOf(deleteColumn), "Shift+ArrowLeft");
    expect(store.shortcutLabel("deleteColumn")).toBe("Shift+←");

    store.resetAllKeybindings();
    expect(store.shortcutLabel("deleteColumn")).toBe("dd");
    expect(store.shortcutLabel("showShortcuts")).toBeNull();
  });

  it("shortcutLabel limits the lookup to the given modes", async () => {
    await store.load();
    store.addCustomKeybinding({
      sequence: "z",
      action: "renameDeck",
      modes: ["card"],
      description: "Rename deck",
    });
    try {
      expect(store.shortcutLabel("renameDeck")).toBe("z");
      expect(store.shortcutLabel("renameDeck", ["column"])).toBe("R");
    } finally {
      store.resetAllKeybindings();
    }
  });

  it("rehydrates state from the backend", async () => {
    stub.store.set(
      SETTINGS_DB_KEY,
      JSON.stringify({ ...DEFAULT_SETTINGS, theme: "dark", vimEnabled: false }),
    );
    await store.load();
    expect(store.state.theme).toBe("dark");
    expect(store.state.vimEnabled).toBe(false);
  });

  it("reset() restores defaults and persists them", async () => {
    await store.load();
    store.update("theme", "light");
    await store.persist();
    store.reset();
    await store.persist();

    expect(store.state).toEqual(DEFAULT_SETTINGS);
    const parsed = JSON.parse(stub.store.get(SETTINGS_DB_KEY)!);
    expect(parsed.theme).toBe("auto");
  });

  it("reset() keeps the tutorial progress", async () => {
    await store.load();
    const tutorial = { prompted: true, completed: true, lastStep: 0, version: 1 };
    store.update("tutorial", tutorial);
    store.reset();
    expect(store.state).toEqual({ ...DEFAULT_SETTINGS, tutorial });
  });

  it("falls back to defaults if the backend rejects", async () => {
    const broken = new SettingsStore(async () => {
      throw new Error("offline");
    });
    await broken.load();
    expect(broken.state).toEqual(DEFAULT_SETTINGS);
    expect(broken.loaded).toBe(true);
  });

  it("sets and persists a keybinding override", async () => {
    await store.load();
    store.setKeybindingOverride("sig-1", "x");
    await store.persist();

    expect(store.state.keybindingOverrides).toEqual({ "sig-1": "x" });
    const parsed = JSON.parse(stub.store.get(SETTINGS_DB_KEY)!);
    expect(parsed.keybindingOverrides).toEqual({ "sig-1": "x" });
  });

  it("clears several overrides at once (single binding or per-command reset)", async () => {
    await store.load();
    store.setKeybindingOverride("sig-1", "x");
    store.setKeybindingOverride("sig-2", null);
    store.setKeybindingOverride("sig-3", "y");
    store.clearKeybindingOverrides(["sig-1", "sig-2", "missing"]);

    expect(store.state.keybindingOverrides).toEqual({ "sig-3": "y" });
  });

  it("adds, updates, and removes custom keybindings", async () => {
    await store.load();
    store.addCustomKeybinding({
      sequence: "z",
      action: "undo",
      modes: ["card"],
      description: "Undo",
    });
    expect(store.state.customKeybindings).toHaveLength(1);

    store.updateCustomKeybinding(0, {
      ...store.state.customKeybindings[0],
      sequence: "Z",
    });
    expect(store.state.customKeybindings[0].sequence).toBe("Z");

    store.removeCustomKeybinding(0);
    expect(store.state.customKeybindings).toEqual([]);
  });

  it("persists custom keybindings", async () => {
    await store.load();
    store.addCustomKeybinding({
      sequence: "z",
      action: "undo",
      modes: ["card"],
      description: "Undo",
    });
    await store.persist();
    const parsed = JSON.parse(stub.store.get(SETTINGS_DB_KEY)!);
    expect(parsed.customKeybindings).toHaveLength(1);
    expect(parsed.customKeybindings[0].sequence).toBe("z");
  });

  it("resetAllKeybindings clears overrides and custom bindings", async () => {
    await store.load();
    store.update("theme", "dark");
    store.setKeybindingOverride("sig-1", "x");
    store.addCustomKeybinding({
      sequence: "z",
      action: "undo",
      modes: ["card"],
      description: "Undo",
    });
    store.resetAllKeybindings();

    expect(store.state.keybindingOverrides).toEqual({});
    expect(store.state.customKeybindings).toEqual([]);
    expect(store.state.theme).toBe("dark"); // unrelated settings untouched
  });
});

describe("SettingsStore with a database shared by several tabs", () => {
  let backend: DatabaseBackend;
  let mine: SettingsStore;
  let theirs: SettingsStore;
  const flush = () => Promise.all([mine.persist(), theirs.persist()]);

  beforeEach(async () => {
    backend = createInProcessBackend();
    [mine, theirs] = [new SettingsStore(async () => backend), new SettingsStore(async () => backend)];
    await Promise.all([mine.load(), theirs.load()]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setKeybindingOverrides({}, []);
  });

  it("keeps changes to different settings made at the same time", async () => {
    mine.update("theme", "dark");
    theirs.update("fontSize", 20);
    mine.setKeybindingOverride("sig-1", "x");
    theirs.setKeybindingOverride("sig-2", null);
    await flush();
    await Promise.all([mine.refresh(), theirs.refresh()]);
    const expected = {
      ...DEFAULT_SETTINGS,
      theme: "dark",
      fontSize: 20,
      keybindingOverrides: { "sig-1": "x", "sig-2": null },
    };
    expect(mine.state).toEqual(expected);
    expect(theirs.state).toEqual(expected);
  });

  it("resets everything, also what was changed elsewhere since", async () => {
    theirs.update("fontSize", 20);
    theirs.addCustomKeybinding({ sequence: "z", action: "undo", modes: ["card"], description: "" });
    await flush();
    mine.reset();
    await flush();
    await theirs.refresh();
    expect(theirs.state).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps the tutorial completed, whatever a tab still in it saves", async () => {
    mine.updateTutorial({ lastStep: 3, version: 1 });
    await flush();
    theirs.updateTutorial({ completed: true, prompted: true, lastStep: 0, version: 1 });
    await flush();
    mine.updateTutorial({ lastStep: 4, version: 1 });
    await flush();
    await theirs.refresh();
    const tutorial = { completed: true, prompted: true, lastStep: 4, version: 1 };
    expect(theirs.state.tutorial).toEqual(tutorial);
    // A reset in a tab that has not heard of it leaves it alone, too.
    mine.reset();
    await flush();
    await theirs.refresh();
    expect(theirs.state.tutorial).toEqual(tutorial);
  });

  it("clears an override that is stored under a renamed signature", async () => {
    await backend.setSettings(
      SETTINGS_DB_KEY,
      JSON.stringify({ keybindingOverrides: { "startEdit card a": "x" } }),
    );
    await mine.refresh();
    expect(mine.state.keybindingOverrides).toEqual({ "startEditAtEnd card a": "x" });
    mine.clearKeybindingOverrides(["startEditAtEnd card a"]);
    await flush();
    await theirs.refresh();
    expect(theirs.state.keybindingOverrides).toEqual({});
  });

  it("does not undo a change made while it reads", async () => {
    const read = backend.getSettings.bind(backend);
    vi.spyOn(backend, "getSettings").mockImplementationOnce(async (key) => {
      const raw = await read(key);
      mine.update("theme", "dark");
      return raw;
    });
    await mine.refresh();
    expect(mine.state.theme).toBe("dark");
  });

  it("keeps the current settings when they cannot be read, and tells so", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    theirs.update("theme", "dark");
    await flush();
    vi.spyOn(backend, "getSettings").mockRejectedValueOnce(new Error("offline"));
    expect(await mine.refresh()).toBe(false);
    expect(mine.state).toEqual(DEFAULT_SETTINGS);
    expect(await mine.refresh()).toBe(true);
    expect(mine.state.theme).toBe("dark");
  });

  describe("after a write failed", () => {
    beforeEach(async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      await backend.setSettings(
        SETTINGS_DB_KEY,
        JSON.stringify({ theme: "light", keybindingOverrides: { "sig-1": "y", "sig-2": "z" } }),
      );
      await Promise.all([mine.refresh(), theirs.refresh()]);
    });

    const failOnce = async (...changes: (() => void)[]) => {
      for (const change of changes) {
        vi.spyOn(backend, "mergeSettings").mockRejectedValueOnce(new Error("offline"));
        change();
        await mine.refresh();
      }
    };

    it("writes the change with the next one, and shows it until then", async () => {
      await failOnce(
        () => mine.update("theme", "dark"),
        () => mine.update("vimEnabled", true),
      );
      expect(mine.state).toMatchObject({ theme: "dark", vimEnabled: true });
      mine.update("fontSize", 20);
      await flush();
      await theirs.refresh();
      expect(theirs.state).toMatchObject({ theme: "dark", vimEnabled: true, fontSize: 20 });
    });

    it("keeps what another tab wrote to the same setting since", async () => {
      await failOnce(() => mine.update("theme", "dark"));
      theirs.update("theme", "auto");
      await theirs.persist();
      // Whether or not this tab heard of it.
      mine.update("fontSize", 20);
      await flush();
      await mine.refresh();
      expect(mine.state).toMatchObject({ theme: "auto", fontSize: 20 });

      await failOnce(() => mine.update("theme", "dark"));
      theirs.update("theme", "light");
      await theirs.persist();
      await mine.refresh();
      expect(mine.state.theme).toBe("light");
      await flush();
      await theirs.refresh();
      expect(theirs.state.theme).toBe("light");
    });

    it("replaces the change by a later one to the same setting", async () => {
      await failOnce(() => mine.update("theme", "dark"));
      theirs.update("theme", "auto");
      await theirs.persist();
      mine.update("theme", "light");
      await flush();
      await theirs.refresh();
      expect(theirs.state.theme).toBe("light");
    });

    it("keeps the order of a reset and an override set after it", async () => {
      await failOnce(
        () => mine.resetAllKeybindings(),
        () => mine.setKeybindingOverride("sig-1", "x"),
      );
      expect(mine.state.keybindingOverrides).toEqual({ "sig-1": "x" });
      await flush();
      await theirs.refresh();
      expect(theirs.state.keybindingOverrides).toEqual({ "sig-1": "x" });
    });
  });

  it("keeps the settings when they cannot be read", async () => {
    mine.update("theme", "dark");
    await flush();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(backend, "getSettings").mockRejectedValue(new Error("offline"));
    await mine.refresh();
    expect(warn).toHaveBeenCalledOnce();
    expect(mine.state.theme).toBe("dark");
  });
});
