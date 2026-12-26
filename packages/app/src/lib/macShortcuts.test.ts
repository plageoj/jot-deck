import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeckData } from "#lib/deckData.svelte.ts";
import type { FocusManager } from "#lib/focusManager.svelte.ts";
import { makeCard, makeColumn } from "./__fixtures__/models";
import { boardState } from "./__fixtures__/boardBackend";
import { setupBoard } from "./__fixtures__/boardHarness";
import {
  DEFAULT_KEYBINDINGS,
  describeBinding,
  findAction,
  formatBinding,
  isValidPrefix,
  setKeybindingOverrides,
  signatureOf,
  toStoredSequence,
  type KeyBinding,
} from "./keybindings";
import { normalizeKey } from "./keyProcessor";

vi.mock("#lib/db/index.ts", async () => {
  const { mockBackend } = await import("./__fixtures__/boardBackend");
  return { getDatabase: async () => mockBackend };
});

const { ActionDispatcher } = await import("./actionDispatcher.svelte");

const MAC = "MacIntel";
const WINDOWS = "Win32";

function usePlatform(platform: string) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
}

function keydown(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, cancelable: true, ...init });
  Object.defineProperty(event, "target", { value: document.body });
  return event;
}

const cmd = (key: string, init: KeyboardEventInit = {}) =>
  keydown(key, { metaKey: true, ...init });

function defaultBinding(sequence: string): KeyBinding {
  const binding = DEFAULT_KEYBINDINGS.find((b) => b.sequence === sequence);
  if (!binding) throw new Error(`No default binding on ${sequence}`);
  return binding;
}

afterEach(() => {
  setKeybindingOverrides({});
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("normalizeKey with Cmd", () => {
  it("reports Cmd as Meta on macOS", () => {
    usePlatform(MAC);
    expect(normalizeKey(cmd("p"))).toBe("Meta+p");
    expect(normalizeKey(cmd(","))).toBe("Meta+,");
    expect(normalizeKey(cmd("ArrowUp"))).toBe("Meta+ArrowUp");
  });

  it("takes the letter case from Shift, whatever case macOS reports", () => {
    usePlatform(MAC);
    expect(normalizeKey(cmd("z", { shiftKey: true }))).toBe("Meta+Shift+Z");
    expect(normalizeKey(cmd("Z", { shiftKey: true }))).toBe("Meta+Shift+Z");
    expect(normalizeKey(cmd("P"))).toBe("Meta+p"); // Caps Lock
  });

  it("leaves system keys and further modifiers to macOS", () => {
    usePlatform(MAC);
    for (const key of ["q", "w", "h", "m", "Tab", "Enter", "Escape", "Delete", "F1"]) {
      expect(normalizeKey(cmd(key))).toBeNull();
    }
    expect(normalizeKey(cmd("p", { altKey: true }))).toBeNull();
    expect(normalizeKey(cmd("p", { ctrlKey: true }))).toBeNull();
  });

  it("keeps Ctrl shortcuts as they are on macOS", () => {
    usePlatform(MAC);
    expect(normalizeKey(keydown("p", { ctrlKey: true }))).toBe("Ctrl+p");
    expect(normalizeKey(keydown("w", { ctrlKey: true }))).toBe("Ctrl+w");
  });

  it("ignores the Win / Super key elsewhere", () => {
    usePlatform(WINDOWS);
    for (const key of ["p", "c", "v", "ArrowUp"]) {
      expect(normalizeKey(cmd(key))).toBeNull();
    }
  });
});

describe("bindings reached with Cmd", () => {
  it("matches app shortcuts defined with Ctrl", () => {
    expect(findAction("Meta+p", "column")).toBe("showDeckPalette");
    expect(findAction("Meta+Shift+P", "card")).toBe("showCommandPalette");
    expect(findAction("Meta+,", "card")).toBe("showSettings");
    expect(findAction("Meta+n", "column")).toBe("newDeck");
    expect(findAction("Meta+t", "column")).toBe("showColumnPalette");
    expect(findAction("Meta+z", "card")).toBe("undo");
    expect(findAction("Meta+Shift+Z", "card")).toBe("redo");
    expect(findAction("Meta+c", "card")).toBe("copyCardText");
    expect(findAction("Meta+x", "card")).toBe("cutCardText");
    expect(findAction("Meta+ArrowDown", "card")).toBe("goLast");
  });

  it("does not match scrolling, Vim redo, close window or paste", () => {
    for (const key of ["u", "d", "r", "w", "v"]) {
      expect(findAction(`Meta+${key}`, "card")).toBeNull();
      expect(findAction(`Meta+${key}`, "column")).toBeNull();
      expect(isValidPrefix(`Meta+${key}`, "card")).toBe(false);
    }
  });

  it("follows user remaps and multi-key additions", () => {
    setKeybindingOverrides({ [signatureOf(defaultBinding("Ctrl+p"))]: "Ctrl+e" }, [
      { sequence: "Ctrl+kd", action: "newDeck", modes: ["column"], description: "" },
    ]);
    expect(findAction("Meta+e", "column")).toBe("showDeckPalette");
    expect(findAction("Meta+p", "column")).toBeNull();
    expect(isValidPrefix("Meta+k", "column")).toBe(true);
    expect(findAction("Meta+kd", "column")).toBe("newDeck");
  });

  it("matches bindings recorded with Caps Lock on", () => {
    const add = (sequence: string, action: string): KeyBinding => ({
      sequence,
      action,
      modes: ["column"],
      description: "",
    });
    setKeybindingOverrides({}, [
      add("Ctrl+E", "newDeck"),
      add("Ctrl+Shift+j", "undo"),
      add("Ctrl+Kd", "redo"),
    ]);
    expect(findAction("Meta+e", "column")).toBe("newDeck");
    expect(findAction("Meta+Shift+J", "column")).toBe("undo");
    expect(isValidPrefix("Meta+k", "column")).toBe(true);
    expect(findAction("Meta+kd", "column")).toBe("redo");
    // Ctrl keeps telling the two apart, and an exact match wins for Cmd.
    expect(findAction("Ctrl+e", "column")).toBeNull();
    setKeybindingOverrides({}, [add("Ctrl+E", "newDeck"), add("Ctrl+e", "undo")]);
    expect(findAction("Meta+e", "column")).toBe("undo");
  });

  it("limits the Ctrl-only rule to the default key", () => {
    const signature = signatureOf(defaultBinding("Ctrl+d"));
    setKeybindingOverrides({ [signature]: "Ctrl+j" });
    expect(findAction("Meta+j", "card")).toBe("scrollHalfPageDown");
    setKeybindingOverrides({ [signature]: "Ctrl+d" });
    expect(findAction("Meta+d", "card")).toBeNull();
    expect(findAction("Ctrl+d", "card")).toBe("scrollHalfPageDown");
  });

  it("never lets a custom binding take a macOS system key", () => {
    usePlatform(MAC);
    const custom = { sequence: "Ctrl+q", action: "undo", modes: ["card" as const], description: "" };
    setKeybindingOverrides({}, [custom]);
    expect(normalizeKey(cmd("q"))).toBeNull();
    expect(formatBinding(custom)).toBe("Ctrl+q");
  });

  it("stores a recorded Cmd key as Ctrl", () => {
    expect(toStoredSequence("Meta+Shift+E")).toBe("Ctrl+Shift+E");
    expect(toStoredSequence("gMeta+e")).toBe("gCtrl+e");
    expect(toStoredSequence("Ctrl+e")).toBe("Ctrl+e");
  });
});

describe("formatBinding", () => {
  it("shows ⌘ on macOS only where Cmd works", () => {
    usePlatform(MAC);
    expect(formatBinding(defaultBinding("Ctrl+p"))).toBe("⌘p");
    expect(formatBinding(defaultBinding("Ctrl+Shift+P"))).toBe("⌘⇧P");
    expect(formatBinding(defaultBinding("Ctrl+ArrowUp"))).toBe("⌘↑");
    expect(formatBinding(defaultBinding("Ctrl+u"))).toBe("Ctrl+u");
    expect(formatBinding(defaultBinding("Ctrl+r"))).toBe("Ctrl+r");
    expect(formatBinding(defaultBinding("Ctrl+w"))).toBe("Ctrl+w");
    expect(describeBinding({ sequence: "Ctrl+Enter" })).toBe("⌘Enter");
  });

  it("is unchanged elsewhere", () => {
    usePlatform(WINDOWS);
    expect(formatBinding(defaultBinding("Ctrl+p"))).toBe("Ctrl+p");
    expect(formatBinding(defaultBinding("Ctrl+ArrowUp"))).toBe("Ctrl+↑");
    expect(describeBinding({ sequence: "Ctrl+Enter" })).toBe("Ctrl+Enter");
  });
});

describe("ActionDispatcher with Cmd", () => {
  let data: DeckData;
  let focus: FocusManager;
  let dispatcher: InstanceType<typeof ActionDispatcher>;
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    usePlatform(MAC);
    ({ data, focus } = await setupBoard({
      columns: [makeColumn("col-0", "deck-1", { position: 0 })],
      cards: {
        "col-0": [
          makeCard("c-0", "col-0", { content: "https://a.example https://b.example" }),
          makeCard("c-1", "col-0", { position: 1 }),
        ],
      },
    }));
    focus.focusMode = "card";
    dispatcher = new ActionDispatcher(data, focus);
    writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { platform: MAC, clipboard: { writeText } });
  });

  afterEach(() => vi.unstubAllGlobals());

  function press(event: KeyboardEvent): boolean {
    dispatcher.handleKeydown(event);
    return event.defaultPrevented;
  }

  function selectText() {
    document.body.textContent = "selected";
    document.getSelection()?.selectAllChildren(document.body);
  }

  it("runs an app shortcut and keeps the event from the OS", () => {
    expect(press(cmd("p"))).toBe(true);
    expect(focus.activePalette).toBe("deck");
  });

  it("leaves unbound combos to the OS", () => {
    for (const key of ["q", "w", "h", "m", "a", "v", "r", "d", "u", "Tab", "Enter"]) {
      expect(press(cmd(key))).toBe(false);
    }
    expect(focus.focusMode).toBe("card");
    expect(focus.focusedCardIndex).toBe(0);
  });

  it("Cmd+c copies the focused card without a selection", () => {
    expect(press(cmd("c"))).toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://a.example https://b.example");
  });

  it("Cmd+c / Cmd+x leave selected text to the OS", async () => {
    selectText();
    expect(press(cmd("c"))).toBe(false);
    expect(press(cmd("x"))).toBe(false);
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();
    expect(boardState.cardsByColumn.get("col-0")).toHaveLength(2);
  });

  it("leaves selected text to the OS on an empty or failed deck", () => {
    setKeybindingOverrides({}, [
      { sequence: "Ctrl+c", action: "showDeckPalette", modes: ["column"], description: "" },
    ]);
    selectText();
    data.columns = [];
    expect(press(cmd("c"))).toBe(false);
    data.deckLoadError = "failed";
    expect(press(cmd("c"))).toBe(false);
    expect(focus.activePalette).toBeNull();

    document.getSelection()?.removeAllRanges();
    expect(press(cmd("c"))).toBe(true);
    expect(focus.activePalette).toBe("deck");
  });

  it("Ctrl+c still copies the card when text is selected", () => {
    selectText();
    expect(press(keydown("c", { ctrlKey: true }))).toBe(true);
    expect(writeText).toHaveBeenCalled();
  });

  it("toggles the cheatsheet with Cmd+/ but not Cmd+?", () => {
    expect(press(cmd("?", { shiftKey: true }))).toBe(false);
    expect(focus.showCheatsheet).toBe(false);
    expect(press(cmd("/"))).toBe(true);
    expect(focus.showCheatsheet).toBe(true);
    expect(press(cmd("/"))).toBe(true);
    expect(focus.showCheatsheet).toBe(false);
  });

  it("link hints close on any Cmd combo and swallow only our shortcuts", () => {
    const showHints = () => {
      press(keydown("x"));
      expect(focus.linkHints).not.toBeNull();
    };
    showHints();
    expect(press(cmd("q"))).toBe(false);
    expect(focus.linkHints).toBeNull();

    showHints();
    expect(press(cmd("p"))).toBe(true);
    expect(focus.linkHints).toBeNull();
    expect(focus.activePalette).toBeNull();
  });

  it("does nothing with the Win / Super key elsewhere", () => {
    vi.stubGlobal("navigator", { platform: WINDOWS, clipboard: { writeText } });
    for (const key of ["p", "c", "x", ",", "/", "z"]) {
      expect(press(cmd(key))).toBe(false);
    }
    expect(focus.activePalette).toBeNull();
    expect(focus.showCheatsheet).toBe(false);
    expect(writeText).not.toHaveBeenCalled();
  });
});
