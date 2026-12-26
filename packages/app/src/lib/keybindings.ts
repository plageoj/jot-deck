import { isMac } from "./platform";

export type FocusMode = "column" | "card" | "edit" | "command";

export interface KeyBinding {
  sequence: string;
  action: string;
  modes: FocusMode[];
  description: string;
  /** On macOS, `Ctrl+` in the sequence means Ctrl only; Cmd does not stand in for it. */
  ctrlOnly?: boolean;
}

export const DEFAULT_KEYBINDINGS: KeyBinding[] = [
  // Column focus - Navigation
  { sequence: "h", action: "moveLeft", modes: ["column"], description: "Move to left column" },
  { sequence: "ArrowLeft", action: "moveLeft", modes: ["column"], description: "Move to left column" },
  { sequence: "l", action: "moveRight", modes: ["column"], description: "Move to right column" },
  { sequence: "ArrowRight", action: "moveRight", modes: ["column"], description: "Move to right column" },
  { sequence: "j", action: "enterCardFocusFirst", modes: ["column"], description: "Focus first card" },
  { sequence: "ArrowDown", action: "enterCardFocusFirst", modes: ["column"], description: "Focus first card" },
  { sequence: "k", action: "enterCardFocusLast", modes: ["column"], description: "Focus last card" },
  { sequence: "ArrowUp", action: "enterCardFocusLast", modes: ["column"], description: "Focus last card" },
  { sequence: "Enter", action: "enterCardFocusFirst", modes: ["column"], description: "Focus first card" },

  // Column focus - Operations
  { sequence: "H", action: "reorderColumnLeft", modes: ["column"], description: "Move column left" },
  { sequence: "Shift+ArrowLeft", action: "reorderColumnLeft", modes: ["column"], description: "Move column left" },
  { sequence: "L", action: "reorderColumnRight", modes: ["column"], description: "Move column right" },
  { sequence: "Shift+ArrowRight", action: "reorderColumnRight", modes: ["column"], description: "Move column right" },
  { sequence: "o", action: "createCard", modes: ["column"], description: "New card" },
  { sequence: "n", action: "createCard", modes: ["column"], description: "New card" },
  { sequence: "c", action: "createColumn", modes: ["column"], description: "New column" },
  { sequence: "c", action: "createColumn", modes: ["card"], description: "New column" },
  { sequence: "N", action: "createColumn", modes: ["column", "card"], description: "New column" },
  { sequence: "r", action: "renameColumn", modes: ["column", "card"], description: "Rename column" },
  { sequence: "F2", action: "renameColumn", modes: ["column", "card"], description: "Rename column" },
  { sequence: "dd", action: "deleteColumn", modes: ["column"], description: "Delete column" },
  { sequence: "Delete", action: "deleteColumn", modes: ["column"], description: "Delete column" },
  { sequence: "Ctrl+w", action: "deleteColumn", modes: ["column"], description: "Delete column" },

  // Card focus - Navigation
  { sequence: "j", action: "moveDown", modes: ["card"], description: "Move down" },
  { sequence: "ArrowDown", action: "moveDown", modes: ["card"], description: "Move down" },
  { sequence: "k", action: "moveUp", modes: ["card"], description: "Move up" },
  { sequence: "ArrowUp", action: "moveUp", modes: ["card"], description: "Move up" },
  { sequence: "h", action: "moveLeft", modes: ["card"], description: "Move to left column" },
  { sequence: "ArrowLeft", action: "moveLeft", modes: ["card"], description: "Move to left column" },
  { sequence: "l", action: "moveRight", modes: ["card"], description: "Move to right column" },
  { sequence: "ArrowRight", action: "moveRight", modes: ["card"], description: "Move to right column" },
  { sequence: "gg", action: "goFirst", modes: ["card"], description: "Go to first" },
  { sequence: "Ctrl+ArrowUp", action: "goFirst", modes: ["card"], description: "Go to first" },
  { sequence: "G", action: "goLast", modes: ["card"], description: "Go to last" },
  { sequence: "Ctrl+ArrowDown", action: "goLast", modes: ["card"], description: "Go to last" },
  { sequence: "Ctrl+u", action: "scrollHalfPageUp", modes: ["card"], description: "Half page up", ctrlOnly: true },
  { sequence: "PageUp", action: "scrollHalfPageUp", modes: ["card"], description: "Half page up" },
  { sequence: "Ctrl+d", action: "scrollHalfPageDown", modes: ["card"], description: "Half page down", ctrlOnly: true },
  { sequence: "PageDown", action: "scrollHalfPageDown", modes: ["card"], description: "Half page down" },
  { sequence: "Escape", action: "exitToColumn", modes: ["card"], description: "Back to column focus" },

  // Card focus - Move card
  { sequence: "H", action: "moveCardLeft", modes: ["card"], description: "Move card to left column" },
  { sequence: "Shift+ArrowLeft", action: "moveCardLeft", modes: ["card"], description: "Move card to left column" },
  { sequence: "L", action: "moveCardRight", modes: ["card"], description: "Move card to right column" },
  { sequence: "Shift+ArrowRight", action: "moveCardRight", modes: ["card"], description: "Move card to right column" },
  { sequence: "J", action: "reorderCardDown", modes: ["card"], description: "Move card down" },
  { sequence: "Shift+ArrowDown", action: "reorderCardDown", modes: ["card"], description: "Move card down" },
  { sequence: "K", action: "reorderCardUp", modes: ["card"], description: "Move card up" },
  { sequence: "Shift+ArrowUp", action: "reorderCardUp", modes: ["card"], description: "Move card up" },

  // Card focus - Edit
  { sequence: "i", action: "startEdit", modes: ["card"], description: "Edit card" },
  { sequence: "I", action: "startEdit", modes: ["card"], description: "Edit card" },
  { sequence: "Enter", action: "startEdit", modes: ["card"], description: "Edit card" },
  { sequence: "a", action: "startEditAtEnd", modes: ["card"], description: "Edit card at end" },
  { sequence: "A", action: "startEditAtEnd", modes: ["card"], description: "Edit card at end" },

  // Card focus - Create
  { sequence: "o", action: "createCardBelow", modes: ["card"], description: "New card below" },
  { sequence: "n", action: "createCardBelow", modes: ["card"], description: "New card below" },
  { sequence: "O", action: "createCardAbove", modes: ["card"], description: "New card above" },

  // Card focus - Delete/Copy/Paste
  { sequence: "dd", action: "deleteCard", modes: ["card"], description: "Delete card" },
  { sequence: "Delete", action: "deleteCard", modes: ["card"], description: "Delete card" },
  { sequence: "yy", action: "copyCard", modes: ["card"], description: "Copy card" },
  { sequence: "p", action: "pasteBelow", modes: ["card"], description: "Paste below" },
  { sequence: "P", action: "pasteAbove", modes: ["card"], description: "Paste above" },
  { sequence: "Ctrl+c", action: "copyCardText", modes: ["card"], description: "Copy card text to system clipboard" },
  { sequence: "Ctrl+x", action: "cutCardText", modes: ["card"], description: "Cut card text to system clipboard" },

  // Card focus - Score
  { sequence: "f", action: "scoreUp", modes: ["card"], description: "Score +1" },
  { sequence: "+", action: "scoreUp", modes: ["card"], description: "Score +1" },
  { sequence: "=", action: "scoreUp", modes: ["card"], description: "Score +1" },
  { sequence: "F", action: "scoreDown", modes: ["card"], description: "Score -1" },
  { sequence: "-", action: "scoreDown", modes: ["card"], description: "Score -1" },

  // Card focus - Links
  { sequence: "x", action: "openLink", modes: ["card"], description: "Open link" },

  // Common - Jump to column (g prefix)
  { sequence: "g1", action: "jumpToColumn:0", modes: ["column", "card"], description: "Jump to column 1" },
  { sequence: "g2", action: "jumpToColumn:1", modes: ["column", "card"], description: "Jump to column 2" },
  { sequence: "g3", action: "jumpToColumn:2", modes: ["column", "card"], description: "Jump to column 3" },
  { sequence: "g4", action: "jumpToColumn:3", modes: ["column", "card"], description: "Jump to column 4" },
  { sequence: "g5", action: "jumpToColumn:4", modes: ["column", "card"], description: "Jump to column 5" },
  { sequence: "g6", action: "jumpToColumn:5", modes: ["column", "card"], description: "Jump to column 6" },
  { sequence: "g7", action: "jumpToColumn:6", modes: ["column", "card"], description: "Jump to column 7" },
  { sequence: "g8", action: "jumpToColumn:7", modes: ["column", "card"], description: "Jump to column 8" },
  { sequence: "g9", action: "jumpToColumn:8", modes: ["column", "card"], description: "Jump to column 9" },

  // Common - Column palette
  { sequence: "gn", action: "showColumnPalette", modes: ["column", "card"], description: "Switch column" },
  { sequence: "gc", action: "showColumnPalette", modes: ["column", "card"], description: "Switch column" },
  { sequence: "Ctrl+t", action: "showColumnPalette", modes: ["column", "card"], description: "Switch column" },

  // Common - Tag filter
  { sequence: "/", action: "openTagFilter", modes: ["column", "card"], description: "Filter by tag" },

  // Common - Undo / Redo
  { sequence: "u", action: "undo", modes: ["column", "card"], description: "Undo" },
  { sequence: "Ctrl+z", action: "undo", modes: ["column", "card"], description: "Undo" },
  // Vim's redo key; macOS has Cmd+Shift+Z, and Cmd+R reloads in a browser.
  { sequence: "Ctrl+r", action: "redo", modes: ["column", "card"], description: "Redo", ctrlOnly: true },
  { sequence: "Ctrl+Shift+Z", action: "redo", modes: ["column", "card"], description: "Redo" },

  // Common - Trash
  { sequence: "gt", action: "showTrashPalette", modes: ["column", "card"], description: "Open trash" },

  // Common - Activity (external writes). Lowercase for the card, uppercase for the deck, like r / R.
  { sequence: "t", action: "showCardHistory", modes: ["card"], description: "Card history (external changes)" },
  { sequence: "T", action: "showActivity", modes: ["column", "card"], description: "Activity (external changes)" },

  // Common - Deck
  { sequence: "R", action: "renameDeck", modes: ["column", "card"], description: "Rename deck" },
  { sequence: "Ctrl+n", action: "newDeck", modes: ["column", "card"], description: "New deck" },

  // Common - Palettes
  { sequence: "Ctrl+p", action: "showDeckPalette", modes: ["column", "card"], description: "Switch deck" },
  { sequence: "gh", action: "showDeckPalette", modes: ["column", "card"], description: "Switch deck" },
  { sequence: "gd", action: "showDeckPalette", modes: ["column", "card"], description: "Switch deck" },
  { sequence: "Ctrl+Shift+P", action: "showCommandPalette", modes: ["column", "card"], description: "Command palette" },
  { sequence: "F1", action: "showCommandPalette", modes: ["column", "card"], description: "Command palette" },

  // Common - Settings
  { sequence: "Ctrl+,", action: "showSettings", modes: ["column", "card"], description: "Open settings" },

  // Common - Reporters
  { sequence: "gr", action: "showReporters", modes: ["column", "card"], description: "Manage reporters" },
];

/**
 * Shortcuts driven by native browser events rather than keydown, so they are
 * listed in the cheatsheet but cannot be remapped. Ctrl+v must stay unbound
 * in DEFAULT_KEYBINDINGS: a keydown binding would preventDefault and suppress
 * the `paste` event. `alsoReserves` lists other keys that fire the same
 * native event on some platforms; they are rejected as bindings too but not
 * shown in the cheatsheet.
 */
export const NATIVE_SHORTCUTS: (Omit<KeyBinding, "action"> & { alsoReserves?: string[] })[] = [
  {
    sequence: "Ctrl+v",
    modes: ["card"],
    description: "Paste system clipboard text below",
    // Paste as plain text in Chromium / WebView2
    alsoReserves: ["Ctrl+Shift+V"],
  },
];

/**
 * Whether `sequence` is held by a native shortcut in `mode`. Sequences that
 * merely start with a reserved key count too: pressing that key would then be
 * consumed as a prefix (preventDefault) and suppress the native event.
 */
function isNativeReserved(sequence: string, mode: FocusMode): boolean {
  return NATIVE_SHORTCUTS.some(
    (n) =>
      n.modes.includes(mode) &&
      [n.sequence, ...(n.alsoReserves ?? [])].some((reserved) =>
        sequence.startsWith(reserved),
      ),
  );
}

/**
 * User customization is stored as a map keyed by a *default* binding's stable
 * signature. The value is the user's replacement key sequence, or `null` to
 * disable the binding entirely. Keying off the immutable default (action +
 * modes + default sequence) keeps overrides stable even after the user remaps
 * the effective sequence, and lets stale overrides for removed defaults be
 * dropped harmlessly on resolution.
 */
export type KeybindingOverrides = Record<string, string | null>;

/**
 * Stable identity for a default binding. The default `sequence` never changes
 * (it lives in source), so the signature survives remapping of the effective
 * key.
 */
export function signatureOf(binding: KeyBinding): string {
  const modes = [...binding.modes].sort((a, b) => a.localeCompare(b)).join(",");
  return `${binding.action} ${modes} ${binding.sequence}`;
}

interface ResolvedBinding extends KeyBinding {
  /**
   * Stable signature of the originating binding (the default's signature for
   * overridden/default bindings, the addition's own signature otherwise).
   * Unlike `signatureOf(this)`, it does not change when the effective
   * `sequence` is remapped — so it can identify the binding being edited.
   */
  signature: string;
  /** True for user-remapped defaults and user-added bindings. */
  customized: boolean;
}

/**
 * Resolve effective bindings while preserving each one's stable signature.
 * Shared by `resolveKeybindings` (which projects away the signature) and
 * `findKeybindingConflicts` (which needs it to exclude the edited binding).
 */
function resolveWithSignatures(
  overrides: KeybindingOverrides,
  additions: KeyBinding[]
): ResolvedBinding[] {
  const resolved: ResolvedBinding[] = [];
  for (const binding of DEFAULT_KEYBINDINGS) {
    const signature = signatureOf(binding);
    if (Object.hasOwn(overrides, signature)) {
      const seq = overrides[signature];
      if (seq === null || seq === "") continue; // disabled
      // `ctrlOnly` describes the default key, not the action: once moved to
      // another key, the binding follows the general Cmd rule.
      const ctrlOnly = binding.ctrlOnly && seq === binding.sequence;
      resolved.push({ ...binding, sequence: seq, ctrlOnly, signature, customized: true });
    } else {
      resolved.push({ ...binding, signature, customized: false });
    }
  }
  for (const binding of additions) {
    if (binding.sequence) {
      resolved.push({ ...binding, signature: signatureOf(binding), customized: true });
    }
  }
  return resolved;
}

/**
 * Resolve the effective keybinding list by layering user overrides over the
 * defaults, then appending user-added bindings. A `null` override disables
 * (drops) the binding; a string override replaces its key sequence. Pure —
 * does not touch the active registry.
 */
export function resolveKeybindings(
  overrides: KeybindingOverrides = {},
  additions: KeyBinding[] = []
): KeyBinding[] {
  return resolveWithSignatures(overrides, additions).map(toKeyBinding);
}

function toKeyBinding(b: ResolvedBinding): KeyBinding {
  return {
    sequence: b.sequence,
    action: b.action,
    modes: b.modes,
    description: b.description,
    ...(b.ctrlOnly && { ctrlOnly: true }),
  };
}

export interface KnownAction {
  action: string;
  description: string;
  /** Union of focus modes the action's default bindings apply to. */
  modes: FocusMode[];
}

/**
 * The distinct actions that can be bound, derived from the defaults (in source
 * order). Used to populate the "add binding" action picker. Each action's
 * `modes` is the union of the modes its default bindings use, which seeds a
 * sensible default scope for a new binding.
 */
export function getKnownActions(): KnownAction[] {
  const index = new Map<string, KnownAction>();
  for (const b of DEFAULT_KEYBINDINGS) {
    const existing = index.get(b.action);
    if (existing) {
      for (const m of b.modes) {
        if (!existing.modes.includes(m)) existing.modes.push(m);
      }
    } else {
      index.set(b.action, {
        action: b.action,
        description: b.description,
        modes: [...b.modes],
      });
    }
  }
  return [...index.values()];
}

// The currently active bindings consulted by findAction / isValidPrefix /
// getKeybindingsForMode. Starts as the defaults; the settings layer calls
// setKeybindingOverrides() once persisted customizations have loaded.
let activeBindings: KeyBinding[] = DEFAULT_KEYBINDINGS;
// Same bindings, ordered so the user's customizations win findAction lookups
// over untouched defaults that share a key (e.g. a default added later on a key
// the user had already claimed).
let lookupBindings: KeyBinding[] = DEFAULT_KEYBINDINGS;

/**
 * Take an untouched default out of every mode where the user has a longer
 * sequence starting with its key. The first exact match fires, so a default
 * added later on `t` would otherwise make an existing custom `tt` unreachable.
 */
function yieldToCustomSequences(resolved: ResolvedBinding[]): void {
  const custom = resolved
    .filter((b) => b.customized)
    .map((b) => ({ modes: b.modes, keys: b.sequence.match(KEY_TOKEN) ?? [] }));
  for (const binding of resolved) {
    if (binding.customized) continue;
    const keys = binding.sequence.match(KEY_TOKEN) ?? [];
    binding.modes = binding.modes.filter(
      (mode) =>
        !custom.some(
          (c) =>
            c.modes.includes(mode) &&
            c.keys.length > keys.length &&
            keys.every((key, i) => key === c.keys[i]),
        ),
    );
  }
}

/**
 * Replace the active bindings with defaults + the given overrides + the user's
 * added bindings. Call this whenever the persisted customization changes.
 */
export function setKeybindingOverrides(
  overrides: KeybindingOverrides,
  additions: KeyBinding[] = []
): void {
  // Saved customizations may predate a native shortcut's reservation; drop the
  // reserved modes so a stored binding cannot suppress the native event.
  const resolved = resolveWithSignatures(overrides, additions)
    .map((b) => ({ ...b, modes: b.modes.filter((m) => !isNativeReserved(b.sequence, m)) }))
    .filter((b) => b.modes.length > 0);
  yieldToCustomSequences(resolved);
  activeBindings = resolved.map(toKeyBinding);
  lookupBindings = [
    ...resolved.filter((b) => b.customized),
    ...resolved.filter((b) => !b.customized),
  ].map(toKeyBinding);
}

/**
 * Whether a stored sequence uses a key whose Cmd form belongs to macOS: Quit,
 * Close window, Hide, Minimize.
 */
export function isMacSystemKey(sequence: string): boolean {
  return /Ctrl\+(?:Shift\+)?[qwhm]/i.test(sequence);
}

/** Whether Cmd stands in for Ctrl in this binding on macOS. */
function acceptsCmd(binding: Pick<KeyBinding, "sequence" | "ctrlOnly">): boolean {
  return !binding.ctrlOnly && !isMacSystemKey(binding.sequence);
}

/**
 * The form a pressed sequence is stored in. `normalizeKey` reports Cmd as
 * `Meta+` on macOS; bindings are always written with `Ctrl+`, so the same
 * customization works on every platform.
 */
export function toStoredSequence(pressed: string): string {
  return pressed.replaceAll("Meta+", "Ctrl+");
}

/** Whether `binding` can be typed with the modifiers used in `pressed`. */
function modifiersMatch(binding: KeyBinding, pressed: string): boolean {
  return !pressed.includes("Meta+") || acceptsCmd(binding);
}

/**
 * A stored sequence with the case of each Ctrl+letter taken from Shift, as
 * `normalizeKey` reports it for Cmd. Recording with Caps Lock on stores
 * `Ctrl+E` for an unshifted key, which Cmd would otherwise never match.
 */
function cmdForm(sequence: string): string {
  return sequence.replace(KEY_TOKEN, (token) => {
    if (!/^Ctrl\+(?:Shift\+)?\p{L}$/u.test(token)) return token;
    const letter = token.slice(-1);
    return (
      token.slice(0, -1) +
      (token.includes("Shift+") ? letter.toUpperCase() : letter.toLowerCase())
    );
  });
}

/**
 * Find the action for a given key sequence and focus mode
 */
export function findAction(sequence: string, mode: FocusMode): string | null {
  const stored = toStoredSequence(sequence);
  const candidates = lookupBindings.filter(
    (b) => b.modes.includes(mode) && modifiersMatch(b, sequence)
  );
  const binding =
    candidates.find((b) => b.sequence === stored) ??
    (sequence.includes("Meta+")
      ? candidates.find((b) => cmdForm(b.sequence) === stored)
      : undefined);
  return binding?.action ?? null;
}

/**
 * Check if the given sequence is a valid prefix for any keybinding
 */
export function isValidPrefix(sequence: string, mode: FocusMode): boolean {
  const stored = toStoredSequence(sequence);
  const withCmd = sequence.includes("Meta+");
  return activeBindings.some((b) => {
    if (!b.modes.includes(mode) || !modifiersMatch(b, sequence)) return false;
    const candidate = withCmd ? cmdForm(b.sequence) : b.sequence;
    return candidate.startsWith(stored) && candidate !== stored;
  });
}

/** One pressed key of a stored sequence, modifiers included (`Ctrl+p`, `ArrowLeft`, `g`). */
const KEY_TOKEN =
  /(?:(?:Ctrl|Shift|Alt|Meta)\+)*(?:Arrow(?:Left|Right|Up|Down)|Escape|Enter|Delete|PageUp|PageDown|F\d{1,2}|.)/gu;

/**
 * Whether typing `sequence` in `mode` runs `action`: the sequence resolves to
 * it, and no shorter run of its leading keys fires another binding first (the
 * key processor acts on the first exact match, so a user-bound `g` makes `gg`
 * unreachable).
 */
function reaches(sequence: string, mode: FocusMode, action: string): boolean {
  const keys = sequence.match(KEY_TOKEN) ?? [];
  let prefix = "";
  for (const key of keys.slice(0, -1)) {
    prefix += key;
    if (findAction(prefix, mode)) return false;
  }
  return findAction(sequence, mode) === action;
}

/**
 * Get all keybindings for display (cheatsheet). A binding that typing its key
 * would not run (another binding claims the key or a leading part of it) is
 * left out.
 */
export function getKeybindingsForMode(mode: FocusMode): KeyBinding[] {
  return activeBindings.filter(
    (b) => b.modes.includes(mode) && reaches(b.sequence, mode, b.action)
  );
}

/**
 * The binding shown as an action's shortcut in hints and the command
 * palette: the first effective binding in any of `modes`, with the user's
 * customizations first. A binding that typing its key would not run is
 * skipped, as is a browser-reserved key when `inBrowser` (the page never sees
 * it). `null` when no key reaches the action.
 */
export function findShortcut(
  action: string,
  modes: FocusMode[] = ["column", "card"],
  { inBrowser = false }: { inBrowser?: boolean } = {},
): KeyBinding | null {
  const binding = lookupBindings.find(
    (b) =>
      b.action === action &&
      !(inBrowser && isBrowserReserved(b.sequence)) &&
      b.modes.some((m) => modes.includes(m) && reaches(b.sequence, m, action))
  );
  return binding ?? null;
}

/**
 * How key sequences read on screen. Stored sequences always keep the key names
 * (`Ctrl+Shift+ArrowLeft`); only the display goes through a label set.
 */
export interface KeyLabels {
  /** Label per modifier name (`Ctrl`, `Shift`, `Alt`, `Meta`); unlisted ones show as named. */
  modifiers: Record<string, string>;
  /** Text after each modifier label, e.g. "+" for `Ctrl+P`, "" for `⌘P`. */
  modifierJoiner: string;
  /** Label per named key (`ArrowLeft`, `Enter`, …); unlisted keys show as named. */
  keys: Record<string, string>;
}

export const DEFAULT_KEY_LABELS: KeyLabels = {
  modifiers: {},
  modifierJoiner: "+",
  keys: {
    ArrowLeft: "←",
    ArrowRight: "→",
    ArrowUp: "↑",
    ArrowDown: "↓",
    Enter: "⏎",
  },
};

/** macOS labels for bindings that accept Cmd: the stored `Ctrl` reads as `⌘`. */
const MAC_KEY_LABELS: KeyLabels = {
  modifiers: { Ctrl: "⌘", Shift: "⇧", Alt: "⌥" },
  modifierJoiner: "",
  keys: DEFAULT_KEY_LABELS.keys,
};

/** One token of a stored sequence: a modifier prefix, a named key, or a single character. */
const SEQUENCE_TOKEN =
  /(Ctrl|Shift|Alt|Meta)\+|Arrow(?:Left|Right|Up|Down)|Escape|Enter|Delete|PageUp|PageDown|F\d{1,2}|./gu;

/** Display form of a key sequence, e.g. "Shift+ArrowLeft" → "Shift+←". */
export function formatSequence(
  sequence: string,
  labels: KeyLabels = DEFAULT_KEY_LABELS,
): string {
  return sequence.replace(SEQUENCE_TOKEN, (token, modifier?: string) =>
    modifier
      ? (labels.modifiers[modifier] ?? modifier) + labels.modifierJoiner
      : (labels.keys[token] ?? token),
  );
}

type DisplayedKey = Pick<KeyBinding, "sequence" | "ctrlOnly">;

function keyLabelsFor(binding: DisplayedKey): KeyLabels {
  return isMac() && acceptsCmd(binding) ? MAC_KEY_LABELS : DEFAULT_KEY_LABELS;
}

/** A binding's key as the current platform writes it: `Ctrl+p`, or `⌘p` on macOS. */
export function formatBinding(binding: DisplayedKey): string {
  return formatSequence(binding.sequence, keyLabelsFor(binding));
}

/** Like `formatBinding`, but naming keys instead of using symbols (`ArrowLeft`), for tooltips. */
export function describeBinding(binding: DisplayedKey): string {
  return formatSequence(binding.sequence, { ...keyLabelsFor(binding), keys: {} });
}

/**
 * Keys a browser keeps for itself — no `preventDefault` reaches them — so they
 * only work in the desktop app (docs/009-web-demo.md). Every action they
 * trigger by default stays reachable in the browser through another binding
 * or the command palette.
 */
const BROWSER_RESERVED_SEQUENCES = new Set(["Ctrl+t", "Ctrl+w", "Ctrl+n", "Ctrl+Shift+P"]);

export function isBrowserReserved(sequence: string): boolean {
  return BROWSER_RESERVED_SEQUENCES.has(sequence);
}

export interface KeybindingConflict {
  severity: "error" | "warn";
  /** The conflicting binding's key sequence. */
  sequence: string;
  /** The conflicting binding's `ctrlOnly`, for display. */
  ctrlOnly?: boolean;
  /** Human-readable description of the conflicting binding. */
  description: string;
}

/**
 * Check whether assigning `candidate` to a binding in `modes` would clash with
 * another effective binding. `excludeSignature` is the signature of the
 * binding being edited, so it doesn't conflict with itself.
 *
 * - `error`: an exact-sequence collision in an overlapping mode (the new key is
 *   already taken — only one action can win).
 * - `warn`: a prefix overlap in an overlapping mode (one sequence is a strict
 *   prefix of the other, so the shorter one shadows the longer during multi-key
 *   entry).
 */
export function findKeybindingConflicts(
  candidate: string,
  modes: FocusMode[],
  excludeSignature: string,
  overrides: KeybindingOverrides = {},
  additions: KeyBinding[] = []
): KeybindingConflict[] {
  const effective = resolveWithSignatures(overrides, additions);
  const conflicts: KeybindingConflict[] = [];
  // A keydown binding on a native shortcut would preventDefault and suppress
  // the native event (e.g. paste), so these keys are never available.
  for (const native of NATIVE_SHORTCUTS) {
    if (modes.some((m) => native.modes.includes(m) && isNativeReserved(candidate, m))) {
      conflicts.push({
        severity: "error",
        sequence: candidate,
        description: native.description,
      });
    }
  }
  for (const b of effective) {
    if (b.signature === excludeSignature) continue;
    const sharesMode = b.modes.some((m) => modes.includes(m));
    if (!sharesMode) continue;
    if (b.sequence === candidate) {
      conflicts.push({
        severity: "error",
        sequence: b.sequence,
        ctrlOnly: b.ctrlOnly,
        description: b.description,
      });
    } else if (
      b.sequence.startsWith(candidate) ||
      candidate.startsWith(b.sequence)
    ) {
      conflicts.push({
        severity: "warn",
        sequence: b.sequence,
        ctrlOnly: b.ctrlOnly,
        description: b.description,
      });
    }
  }
  return conflicts;
}
