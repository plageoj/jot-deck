import { describe, it, expect, afterEach } from "vitest";
import {
  findAction,
  findShortcut,
  isValidPrefix,
  getKeybindingsForMode,
  resolveKeybindings,
  setKeybindingOverrides,
  signatureOf,
  findKeybindingConflicts,
  getKnownActions,
  formatSequence,
  isBrowserReserved,
  DEFAULT_KEY_LABELS,
  DEFAULT_KEYBINDINGS,
  type KeyBinding,
  type KeyLabels,
} from "./keybindings";
import { COMMANDS } from "./commands";

const shortcutFor = (...args: Parameters<typeof findShortcut>): string | null =>
  findShortcut(...args)?.sequence ?? null;

describe("findAction", () => {
  it("should find single-key action in column mode", () => {
    expect(findAction("h", "column")).toBe("moveLeft");
    expect(findAction("l", "column")).toBe("moveRight");
    expect(findAction("j", "column")).toBe("enterCardFocusFirst");
    expect(findAction("r", "column")).toBe("renameColumn");
    expect(findAction("r", "card")).toBe("renameColumn");
    expect(findAction("F2", "column")).toBe("renameColumn");
    expect(findAction("F2", "card")).toBe("renameColumn");
    expect(findAction("R", "column")).toBe("renameDeck");
    expect(findAction("R", "card")).toBe("renameDeck");
  });

  it("should find single-key action in card mode", () => {
    expect(findAction("j", "card")).toBe("moveDown");
    expect(findAction("k", "card")).toBe("moveUp");
    expect(findAction("i", "card")).toBe("startEdit");
    expect(findAction("I", "card")).toBe("startEdit");
    expect(findAction("a", "card")).toBe("startEditAtEnd");
    expect(findAction("A", "card")).toBe("startEditAtEnd");
    expect(findAction("c", "card")).toBe("createColumn");
  });

  it("should find multi-key sequence action", () => {
    expect(findAction("dd", "column")).toBe("deleteColumn");
    expect(findAction("dd", "card")).toBe("deleteCard");
    expect(findAction("yy", "card")).toBe("copyCard");
    expect(findAction("gg", "card")).toBe("goFirst");
  });

  it("should find Ctrl clipboard shortcuts in card focus", () => {
    expect(findAction("Ctrl+c", "card")).toBe("copyCardText");
    expect(findAction("Ctrl+x", "card")).toBe("cutCardText");
    // Left unbound so keydown does not suppress the native paste event.
    expect(findAction("Ctrl+v", "card")).toBeNull();
    expect(findAction("Ctrl+c", "column")).toBeNull();
  });

  it("should find parameterized jump actions", () => {
    expect(findAction("g1", "column")).toBe("jumpToColumn:0");
    expect(findAction("g1", "card")).toBe("jumpToColumn:0");
    expect(findAction("g9", "card")).toBe("jumpToColumn:8");
  });

  it("should find tag filter action in both modes", () => {
    expect(findAction("/", "column")).toBe("openTagFilter");
    expect(findAction("/", "card")).toBe("openTagFilter");
  });

  it("should find undo action in both modes", () => {
    expect(findAction("u", "column")).toBe("undo");
    expect(findAction("u", "card")).toBe("undo");
  });

  it("should find trash palette action in both modes", () => {
    expect(findAction("gt", "column")).toBe("showTrashPalette");
    expect(findAction("gt", "card")).toBe("showTrashPalette");
  });

  it("should find settings action in both modes via Ctrl+,", () => {
    expect(findAction("Ctrl+,", "column")).toBe("showSettings");
    expect(findAction("Ctrl+,", "card")).toBe("showSettings");
  });

  it("should return null for unknown sequences", () => {
    expect(findAction("x", "column")).toBeNull();
    expect(findAction("xyz", "card")).toBeNull();
  });

  it("should return null for sequence valid in wrong mode", () => {
    // "i" is for edit in card mode, not column mode
    expect(findAction("i", "column")).toBeNull();
  });
});

describe("isValidPrefix", () => {
  it("should return true for valid prefix", () => {
    expect(isValidPrefix("d", "column")).toBe(true); // "dd" exists
    expect(isValidPrefix("d", "card")).toBe(true); // "dd" exists
    expect(isValidPrefix("g", "column")).toBe(true); // "g1"-"g9", "gg" exist
    expect(isValidPrefix("g", "card")).toBe(true);
    expect(isValidPrefix("y", "card")).toBe(true); // "yy" exists
  });

  it("should return false for complete sequence", () => {
    expect(isValidPrefix("dd", "column")).toBe(false);
    expect(isValidPrefix("yy", "card")).toBe(false);
  });

  it("should return false for invalid prefix", () => {
    expect(isValidPrefix("x", "column")).toBe(false);
    expect(isValidPrefix("xy", "card")).toBe(false);
  });

  it("should return false for single-key actions", () => {
    // "h" is a complete action, not a prefix
    expect(isValidPrefix("h", "column")).toBe(false);
    expect(isValidPrefix("j", "card")).toBe(false);
  });
});

describe("getKeybindingsForMode", () => {
  it("should return keybindings for column mode", () => {
    const bindings = getKeybindingsForMode("column");
    expect(bindings.length).toBeGreaterThan(0);
    expect(bindings.every((b) => b.modes.includes("column"))).toBe(true);
  });

  it("should return keybindings for card mode", () => {
    const bindings = getKeybindingsForMode("card");
    expect(bindings.length).toBeGreaterThan(0);
    expect(bindings.every((b) => b.modes.includes("card"))).toBe(true);
  });

  it("should return empty array for command mode", () => {
    const bindings = getKeybindingsForMode("command");
    expect(bindings).toEqual([]);
  });

  it("should include shared bindings in both modes", () => {
    const columnBindings = getKeybindingsForMode("column");
    const cardBindings = getKeybindingsForMode("card");

    // "u" (undo) should be in both
    expect(columnBindings.some((b) => b.action === "undo")).toBe(true);
    expect(cardBindings.some((b) => b.action === "undo")).toBe(true);
  });

  it("keeps every default binding when nothing is customized", () => {
    for (const mode of ["column", "card"] as const) {
      const expected = DEFAULT_KEYBINDINGS.filter((b) => b.modes.includes(mode));
      expect(getKeybindingsForMode(mode)).toHaveLength(expected.length);
    }
  });

  it("leaves out a default whose key a customized binding claims", () => {
    setKeybindingOverrides({}, [
      { sequence: "R", action: "redo", modes: ["column"], description: "Redo" },
    ]);
    try {
      const column = getKeybindingsForMode("column");
      expect(column.some((b) => b.action === "renameDeck")).toBe(false);
      expect(column.some((b) => b.action === "redo" && b.sequence === "R")).toBe(true);
      expect(getKeybindingsForMode("card").some((b) => b.action === "renameDeck")).toBe(true);
    } finally {
      setKeybindingOverrides({});
    }
  });

  it("leaves out sequences a shorter customized binding cuts off", () => {
    setKeybindingOverrides({}, [
      { sequence: "g", action: "undo", modes: ["card"], description: "Undo" },
    ]);
    try {
      const card = getKeybindingsForMode("card");
      expect(card.some((b) => b.sequence.startsWith("g") && b.sequence !== "g")).toBe(false);
      expect(getKeybindingsForMode("column").some((b) => b.sequence === "gn")).toBe(true);
    } finally {
      setKeybindingOverrides({});
    }
  });
});

describe("formatSequence", () => {
  it("shows arrows and Enter as symbols", () => {
    expect(formatSequence("ArrowLeft")).toBe("←");
    expect(formatSequence("ArrowRight")).toBe("→");
    expect(formatSequence("ArrowUp")).toBe("↑");
    expect(formatSequence("ArrowDown")).toBe("↓");
    expect(formatSequence("Enter")).toBe("⏎");
  });

  it("keeps modifiers and other keys as written", () => {
    expect(formatSequence("Shift+ArrowLeft")).toBe("Shift+←");
    expect(formatSequence("Ctrl+Enter")).toBe("Ctrl+⏎");
    expect(formatSequence("gn")).toBe("gn");
    expect(formatSequence("Ctrl+Shift+P")).toBe("Ctrl+Shift+P");
  });

  it("keeps literal + and single-character keys intact", () => {
    expect(formatSequence("+")).toBe("+");
    expect(formatSequence("Ctrl+,")).toBe("Ctrl+,");
    expect(formatSequence("dd")).toBe("dd");
    expect(formatSequence("F1")).toBe("F1");
  });

  it("renders through another label set without touching the stored sequence", () => {
    const mac: KeyLabels = {
      modifiers: { Ctrl: "⌃", Shift: "⇧", Alt: "⌥", Meta: "⌘" },
      modifierJoiner: "",
      keys: { ...DEFAULT_KEY_LABELS.keys },
    };
    expect(formatSequence("Ctrl+Shift+P", mac)).toBe("⌃⇧P");
    expect(formatSequence("Meta+Enter", mac)).toBe("⌘⏎");
    expect(formatSequence("gn", mac)).toBe("gn");
  });
});

describe("isBrowserReserved", () => {
  it("flags the keys a browser keeps for itself", () => {
    expect(isBrowserReserved("Ctrl+t")).toBe(true);
    expect(isBrowserReserved("Ctrl+w")).toBe(true);
    expect(isBrowserReserved("Ctrl+n")).toBe(true);
    expect(isBrowserReserved("Ctrl+Shift+P")).toBe(true);
    expect(isBrowserReserved("Ctrl+p")).toBe(false);
    expect(isBrowserReserved("F1")).toBe(false);
  });

  it("leaves every default action reachable in a browser", () => {
    const paletteActions = new Set(COMMANDS.map((c) => c.action));
    for (const reserved of DEFAULT_KEYBINDINGS.filter((b) => isBrowserReserved(b.sequence))) {
      for (const mode of reserved.modes) {
        const alternative = DEFAULT_KEYBINDINGS.find(
          (b) =>
            b.action === reserved.action &&
            b.modes.includes(mode) &&
            !isBrowserReserved(b.sequence),
        );
        expect(
          alternative !== undefined || paletteActions.has(reserved.action),
          `${reserved.sequence} in ${mode} mode`,
        ).toBe(true);
      }
    }
  });
});

describe("signatureOf", () => {
  it("produces a stable, unique signature for every default binding", () => {
    const sigs = DEFAULT_KEYBINDINGS.map(signatureOf);
    expect(new Set(sigs).size).toBe(sigs.length);
  });

  it("is order-independent across modes", () => {
    const a = signatureOf({
      sequence: "x",
      action: "foo",
      modes: ["column", "card"],
      description: "",
    });
    const b = signatureOf({
      sequence: "x",
      action: "foo",
      modes: ["card", "column"],
      description: "",
    });
    expect(a).toBe(b);
  });
});

describe("resolveKeybindings", () => {
  it("returns the defaults unchanged for empty overrides", () => {
    expect(resolveKeybindings({})).toEqual(DEFAULT_KEYBINDINGS);
  });

  it("remaps a binding's sequence", () => {
    const moveLeft = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "moveLeft" && b.sequence === "h",
    )!;
    const sig = signatureOf(moveLeft);
    const resolved = resolveKeybindings({ [sig]: "a" });
    const remapped = resolved.find(
      (b) => b.action === "moveLeft" && b.modes.includes("column"),
    );
    expect(resolved.some((b) => b.sequence === "h" && b.action === "moveLeft"))
      .toBe(true); // the card-mode "h" binding is untouched
    expect(remapped?.sequence).toBe("a");
  });

  it("drops a binding when overridden to null or empty", () => {
    const tagFilter = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "openTagFilter",
    )!;
    const sig = signatureOf(tagFilter);
    expect(
      resolveKeybindings({ [sig]: null }).some(
        (b) => b.action === "openTagFilter",
      ),
    ).toBe(false);
    expect(
      resolveKeybindings({ [sig]: "" }).some(
        (b) => b.action === "openTagFilter",
      ),
    ).toBe(false);
  });

  it("preserves the column-only c binding signature", () => {
    const columnCreate = DEFAULT_KEYBINDINGS.find(
      (b) =>
        b.action === "createColumn" &&
        b.sequence === "c" &&
        b.modes.length === 1 &&
        b.modes[0] === "column",
    )!;
    const resolved = resolveKeybindings({ [signatureOf(columnCreate)]: null });

    expect(signatureOf(columnCreate)).toBe("createColumn column c");
    expect(
      resolved.some(
        (b) =>
          b.action === "createColumn" &&
          b.sequence === "c" &&
          b.modes.includes("column"),
      ),
    ).toBe(false);
    expect(
      resolved.some(
        (b) =>
          b.action === "createColumn" &&
          b.sequence === "c" &&
          b.modes.includes("card"),
      ),
    ).toBe(true);
  });

  it("ignores overrides whose signature matches no default", () => {
    expect(resolveKeybindings({ "nonexistent sig key": "z" })).toEqual(
      DEFAULT_KEYBINDINGS,
    );
  });

  it("appends user-added bindings after the defaults", () => {
    const added: KeyBinding = {
      sequence: "z",
      action: "undo",
      modes: ["card"],
      description: "Undo",
    };
    const resolved = resolveKeybindings({}, [added]);
    expect(resolved).toHaveLength(DEFAULT_KEYBINDINGS.length + 1);
    expect(resolved[resolved.length - 1]).toEqual(added);
  });

  it("skips additions with an empty sequence", () => {
    const added: KeyBinding = {
      sequence: "",
      action: "undo",
      modes: ["card"],
      description: "Undo",
    };
    expect(resolveKeybindings({}, [added])).toHaveLength(
      DEFAULT_KEYBINDINGS.length,
    );
  });
});

describe("getKnownActions", () => {
  it("returns one entry per distinct action", () => {
    const actions = getKnownActions();
    const distinct = new Set(DEFAULT_KEYBINDINGS.map((b) => b.action));
    expect(actions).toHaveLength(distinct.size);
    expect(new Set(actions.map((a) => a.action)).size).toBe(actions.length);
  });

  it("unions the modes across an action's default bindings", () => {
    // "undo" is bound in both column and card modes.
    const undo = getKnownActions().find((a) => a.action === "undo");
    expect(undo?.modes).toEqual(expect.arrayContaining(["column", "card"]));
  });
});

describe("defaults and longer customized sequences", () => {
  afterEach(() => setKeybindingOverrides({}));

  const custom = (sequence: string, modes: KeyBinding["modes"] = ["card"]): KeyBinding => ({
    sequence,
    action: "undo",
    modes,
    description: "Undo",
  });

  it("drops an untouched default that would fire before the sequence is complete", () => {
    setKeybindingOverrides({}, [custom("tt")]);
    expect(findAction("t", "card")).toBeNull();
    expect(isValidPrefix("t", "card")).toBe(true);
    expect(findAction("tt", "card")).toBe("undo");
    expect(shortcutFor("showCardHistory")).toBeNull();
  });

  it("does so only in the modes of the customized binding", () => {
    setKeybindingOverrides({}, [custom("Tx")]);
    expect(findAction("T", "card")).toBeNull();
    expect(findAction("T", "column")).toBe("showActivity");
  });

  it("leaves defaults alone when only the name of a key starts the same", () => {
    setKeybindingOverrides({}, [custom("F5"), custom("ArrowUp")]);
    for (const b of DEFAULT_KEYBINDINGS.filter((b) => ["F", "A", "t", "T"].includes(b.sequence))) {
      for (const mode of b.modes) expect(findAction(b.sequence, mode)).toBe(b.action);
    }
  });

  it("brings the default back with the customization gone", () => {
    setKeybindingOverrides({}, [custom("tt")]);
    setKeybindingOverrides({});
    expect(findAction("t", "card")).toBe("showCardHistory");
  });
});

describe("shortcutFor", () => {
  afterEach(() => setKeybindingOverrides({}));

  const renameDeck = DEFAULT_KEYBINDINGS.find((b) => b.action === "renameDeck")!;

  it("returns the first default binding for the action", () => {
    expect(shortcutFor("renameDeck")).toBe("R");
    expect(shortcutFor("deleteColumn")).toBe("dd");
    expect(shortcutFor("showDeckPalette")).toBe("Ctrl+p");
  });

  it("follows a remapped key", () => {
    setKeybindingOverrides({ [signatureOf(renameDeck)]: "Ctrl+e" });
    expect(shortcutFor("renameDeck")).toBe("Ctrl+e");
  });

  it("prefers a user-added binding over the defaults", () => {
    setKeybindingOverrides({}, [
      { sequence: "z", action: "renameColumn", modes: ["card"], description: "Rename column" },
    ]);
    expect(shortcutFor("renameColumn")).toBe("z");
  });

  it("returns null when every binding is disabled or the action is unbound", () => {
    setKeybindingOverrides({ [signatureOf(renameDeck)]: null });
    expect(shortcutFor("renameDeck")).toBeNull();
    expect(shortcutFor("showShortcuts")).toBeNull();
  });

  it("skips a key another customized binding claims", () => {
    setKeybindingOverrides({}, [
      { sequence: "R", action: "redo", modes: ["column", "card"], description: "Redo" },
    ]);
    expect(shortcutFor("renameDeck")).toBeNull();
    expect(shortcutFor("redo")).toBe("R");
  });

  it("skips a key whose leading part fires another binding first", () => {
    setKeybindingOverrides({}, [
      { sequence: "g", action: "undo", modes: ["column", "card"], description: "Undo" },
    ]);
    expect(shortcutFor("showColumnPalette")).toBe("Ctrl+t");
    expect(shortcutFor("showTrashPalette")).toBeNull();
  });

  it("skips browser-reserved keys in a browser", () => {
    setKeybindingOverrides({}, [
      { sequence: "g", action: "undo", modes: ["column", "card"], description: "Undo" },
    ]);
    expect(shortcutFor("showColumnPalette", undefined, { inBrowser: true })).toBeNull();
    expect(shortcutFor("showColumnPalette", undefined, { inBrowser: false })).toBe("Ctrl+t");
  });

  it("falls back to the next key when the first is browser-reserved", () => {
    // A customized binding ranks first, so Ctrl+t leads the lookup.
    setKeybindingOverrides({}, [
      { sequence: "Ctrl+t", action: "showColumnPalette", modes: ["column"], description: "Switch column" },
    ]);
    expect(shortcutFor("showColumnPalette", ["column"])).toBe("Ctrl+t");
    expect(shortcutFor("showColumnPalette", ["column"], { inBrowser: true })).toBe("gn");
  });

  it("splits a sequence into whole keys, not characters", () => {
    setKeybindingOverrides({}, [
      { sequence: "C", action: "undo", modes: ["column", "card"], description: "Undo" },
    ]);
    expect(shortcutFor("showDeckPalette")).toBe("Ctrl+p");
  });

  it("only considers bindings in the given modes", () => {
    setKeybindingOverrides({}, [
      { sequence: "z", action: "renameDeck", modes: ["card"], description: "Rename deck" },
    ]);
    expect(shortcutFor("renameDeck")).toBe("z");
    expect(shortcutFor("renameDeck", ["column"])).toBe("R");
    expect(shortcutFor("createCardAbove", ["column"])).toBeNull();
    expect(shortcutFor("createCardAbove", ["card"])).toBe("O");
  });
});

describe("setKeybindingOverrides", () => {
  afterEach(() => setKeybindingOverrides({}));

  it("drops saved card-mode bindings on native shortcuts, keeping other modes", () => {
    setKeybindingOverrides({}, [
      { sequence: "Ctrl+v", action: "pasteBelow", modes: ["card", "column"], description: "Paste" },
      { sequence: "Ctrl+Shift+V", action: "pasteAbove", modes: ["card"], description: "Paste above" },
    ]);
    expect(findAction("Ctrl+v", "card")).toBeNull();
    expect(findAction("Ctrl+Shift+V", "card")).toBeNull();
    expect(findAction("Ctrl+v", "column")).toBe("pasteBelow");
  });

  it("drops saved card-mode bindings that start with a native shortcut", () => {
    setKeybindingOverrides({}, [
      { sequence: "Ctrl+Shift+Vq", action: "pasteAbove", modes: ["card"], description: "Paste above" },
    ]);
    expect(isValidPrefix("Ctrl+Shift+V", "card")).toBe(false);
    expect(findAction("Ctrl+Shift+Vq", "card")).toBeNull();
  });

  it("makes findAction reflect a remapped sequence", () => {
    const startEdit = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "startEdit" && b.sequence === "i",
    )!;
    setKeybindingOverrides({ [signatureOf(startEdit)]: "e" });
    expect(findAction("e", "card")).toBe("startEdit");
    expect(findAction("i", "card")).toBeNull();
  });

  it("makes isValidPrefix reflect a remapped multi-key sequence", () => {
    const deleteCard = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "deleteCard" && b.sequence === "dd",
    )!;
    setKeybindingOverrides({ [signatureOf(deleteCard)]: "xy" });
    expect(isValidPrefix("x", "card")).toBe(true);
    expect(findAction("xy", "card")).toBe("deleteCard");
  });

  it("removes a disabled binding from findAction", () => {
    const undo = DEFAULT_KEYBINDINGS.find((b) => b.action === "undo")!;
    setKeybindingOverrides({ [signatureOf(undo)]: null });
    expect(findAction("u", "card")).toBeNull();
  });

  it("makes findAction resolve a user-added binding", () => {
    setKeybindingOverrides({}, [
      { sequence: "z", action: "undo", modes: ["card"], description: "Undo" },
    ]);
    expect(findAction("z", "card")).toBe("undo");
  });

  it("lets a user-added binding win over a default on the same key", () => {
    setKeybindingOverrides({}, [
      { sequence: "c", action: "copyCard", modes: ["card"], description: "Copy card" },
    ]);
    expect(findAction("c", "card")).toBe("copyCard");
    expect(findAction("c", "column")).toBe("createColumn");
  });

  it("lets a remapped default win over a default on the same key", () => {
    const copyCard = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "copyCard" && b.sequence === "yy",
    )!;
    setKeybindingOverrides({ [signatureOf(copyCard)]: "c" });
    expect(findAction("c", "card")).toBe("copyCard");
  });
});

describe("findKeybindingConflicts", () => {
  it("flags an exact-sequence collision in an overlapping mode as an error", () => {
    // "j" in card mode is moveDown; trying to also bind it elsewhere in card.
    const conflicts = findKeybindingConflicts("j", ["card"], "no-such-sig");
    expect(conflicts.some((c) => c.severity === "error")).toBe(true);
  });

  it("rejects a native shortcut key in its mode only", () => {
    const conflicts = findKeybindingConflicts("Ctrl+v", ["card"], "no-such-sig");
    expect(conflicts).toContainEqual(
      expect.objectContaining({ severity: "error", sequence: "Ctrl+v" }),
    );
    expect(findKeybindingConflicts("Ctrl+Shift+V", ["card"], "no-such-sig")).toContainEqual(
      expect.objectContaining({ severity: "error", sequence: "Ctrl+Shift+V" }),
    );
    // Multi-key sequences starting with a reserved key would wait for their
    // next key on it and swallow the native paste as well.
    for (const sequence of ["Ctrl+vq", "Ctrl+Shift+Vq"]) {
      expect(findKeybindingConflicts(sequence, ["card"], "no-such-sig")).toContainEqual(
        expect.objectContaining({ severity: "error", sequence }),
      );
    }
    expect(findKeybindingConflicts("qCtrl+v", ["card"], "no-such-sig")).toEqual([]);
    expect(findKeybindingConflicts("Ctrl+v", ["column"], "no-such-sig")).toEqual([]);
  });

  it("excludes the binding being edited", () => {
    const moveDown = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "moveDown" && b.sequence === "j",
    )!;
    const conflicts = findKeybindingConflicts(
      "j",
      ["card"],
      signatureOf(moveDown),
    );
    expect(conflicts.some((c) => c.severity === "error")).toBe(false);
  });

  it("excludes an already-remapped default from self-conflict", () => {
    // moveDown was remapped j -> q. Re-opening its remap and pressing "q"
    // again must not report a conflict against itself — the exclude key is the
    // stable (default-sequence) signature, not the remapped one.
    const moveDown = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "moveDown" && b.sequence === "j",
    )!;
    const sig = signatureOf(moveDown);
    const conflicts = findKeybindingConflicts("q", ["card"], sig, {
      [sig]: "q",
    });
    expect(conflicts.some((c) => c.severity === "error")).toBe(false);
  });

  it("does not conflict across non-overlapping modes", () => {
    // "o" is createCard in column and createCardBelow in card. A candidate
    // bound only in column should not clash with a card-only binding.
    const conflicts = findKeybindingConflicts("i", ["column"], "no-such-sig");
    // "i" (startEdit) is card-only, so no error in column mode.
    expect(conflicts.some((c) => c.severity === "error")).toBe(false);
  });

  it("warns on a prefix overlap", () => {
    // "g" is a strict prefix of "gg", "g1", "gt", etc. in card mode.
    const conflicts = findKeybindingConflicts("g", ["card"], "no-such-sig");
    expect(conflicts.some((c) => c.severity === "warn")).toBe(true);
  });

  it("detects a collision against a user-added binding", () => {
    const added: KeyBinding = {
      sequence: "z",
      action: "undo",
      modes: ["card"],
      description: "Undo",
    };
    const conflicts = findKeybindingConflicts(
      "z",
      ["card"],
      "no-such-sig",
      {},
      [added],
    );
    expect(conflicts.some((c) => c.severity === "error")).toBe(true);
  });
});

describe("DEFAULT_KEYBINDINGS consistency", () => {
  it("should have no duplicate sequences in same mode", () => {
    const seen = new Map<string, string>();

    for (const binding of DEFAULT_KEYBINDINGS) {
      for (const mode of binding.modes) {
        const key = `${mode}:${binding.sequence}`;
        expect(
          seen.has(key),
          `Duplicate binding: ${key} (${seen.get(key)} and ${binding.action})`
        ).toBe(false);
        seen.set(key, binding.action);
      }
    }
  });

  it("should have descriptions for all bindings", () => {
    for (const binding of DEFAULT_KEYBINDINGS) {
      expect(binding.description).toBeTruthy();
    }
  });
});
