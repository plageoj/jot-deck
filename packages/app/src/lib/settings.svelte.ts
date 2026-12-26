import { getDatabase, isTauri, type DatabaseBackend } from "./db";
import {
  applySettingsChanges,
  isStillWanted,
  parseSettingsObject,
  settingAt,
} from "./db/settings-changes";
import type { SettingsChange } from "./db/types";
import {
  findShortcut,
  formatBinding,
  setKeybindingOverrides,
  type FocusMode,
  type KeyBinding,
  type KeybindingOverrides,
} from "./keybindings";

export type ThemeMode = "auto" | "dark" | "light";

/** Progress of the interactive tutorial (docs/006-tutorial.md). */
export interface TutorialState {
  /** The first-launch prompt has been answered. */
  prompted: boolean;
  completed: boolean;
  /** 1-based step to resume from; 0 when no run was left unfinished. */
  lastStep: number;
  /** Version of the steps `lastStep` and `completed` refer to. */
  version: number;
}

export interface SettingsState {
  theme: ThemeMode;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  markdownEnabled: boolean;
  vimEnabled: boolean;
  /**
   * User keybinding customizations, keyed by a default binding's stable
   * signature (see `signatureOf` in keybindings.ts). Value is the replacement
   * key sequence, or `null` to disable the binding.
   */
  keybindingOverrides: KeybindingOverrides;
  /**
   * Brand-new keybindings the user has added (not derived from defaults).
   * Appended to the resolved defaults by `resolveKeybindings`.
   */
  customKeybindings: KeyBinding[];
  tutorial: TutorialState;
}

export const SETTINGS_DB_KEY = "app";

/** What a change touches: a whole setting, one keybinding override, or one part
 * of the tutorial progress. */
type SettingPath =
  | [keyof SettingsState]
  | ["keybindingOverrides", string]
  | ["tutorial", keyof TutorialState];

/** Whether `change` replaces everything at `path`. */
function covers(change: SettingsChange, path: string[]): boolean {
  return change.path.every((name, i) => name === path[i]);
}

export const DEFAULT_SETTINGS: SettingsState = {
  theme: "auto",
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, Cantarell, sans-serif',
  fontSize: 16,
  lineHeight: 1.5,
  markdownEnabled: true,
  vimEnabled: false,
  keybindingOverrides: {},
  customKeybindings: [],
  tutorial: { prompted: false, completed: false, lastStep: 0, version: 0 },
};

/**
 * Default bindings whose signature changed (e.g. moved to a new action). A
 * saved override under the old signature is carried over to the new one so
 * the user's customization keeps applying.
 */
const RENAMED_BINDING_SIGNATURES: Record<string, string> = {
  "startEdit card a": "startEditAtEnd card a",
};

/**
 * Defensively coerce a raw value into a KeybindingOverrides map: an object
 * whose values are strings or null. Anything else is dropped.
 */
function coerceKeybindingOverrides(value: unknown): KeybindingOverrides {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: KeybindingOverrides = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null || typeof raw === "string") {
      result[key] = raw;
    }
  }
  for (const [from, to] of Object.entries(RENAMED_BINDING_SIGNATURES)) {
    if (!(from in result)) continue;
    if (!(to in result)) result[to] = result[from];
    delete result[from];
  }
  return result;
}

const VALID_MODES = new Set<FocusMode>(["column", "card", "edit", "command"]);

/**
 * Defensively coerce a raw value into a list of well-formed KeyBindings. Each
 * entry must have a non-empty string sequence + action and a non-empty array of
 * valid focus modes; anything malformed is dropped.
 */
function coerceCustomKeybindings(value: unknown): KeyBinding[] {
  if (!Array.isArray(value)) return [];
  const result: KeyBinding[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const b = raw as Partial<KeyBinding>;
    if (typeof b.sequence !== "string" || !b.sequence) continue;
    if (typeof b.action !== "string" || !b.action) continue;
    if (!Array.isArray(b.modes)) continue;
    const modes = b.modes.filter((m) => VALID_MODES.has(m));
    if (modes.length === 0) continue;
    result.push({
      sequence: b.sequence,
      action: b.action,
      modes,
      description: typeof b.description === "string" ? b.description : b.action,
    });
  }
  return result;
}

function coerceTutorial(value: unknown): TutorialState {
  const raw = (value && typeof value === "object" ? value : {}) as Partial<TutorialState>;
  const count = (n: unknown) => (Number.isInteger(n) && (n as number) > 0 ? (n as number) : 0);
  return {
    prompted: raw.prompted === true,
    completed: raw.completed === true,
    lastStep: count(raw.lastStep),
    version: count(raw.version),
  };
}

export const FONT_FAMILY_PRESETS = [
  {
    label: "System Sans",
    value:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Oxygen, Ubuntu, Cantarell, sans-serif',
  },
  {
    label: "System Serif",
    value: 'Georgia, "Times New Roman", Times, serif',
  },
  {
    label: "System Mono",
    value:
      '"Cascadia Code", "Consolas", "Menlo", "Liberation Mono", monospace',
  },
];

export const FONT_SIZE_MIN = 11;
export const FONT_SIZE_MAX = 22;
export const LINE_HEIGHT_MIN = 1;
export const LINE_HEIGHT_MAX = 2.2;

function clampNumber(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Parse a JSON string from the settings table and merge it with defaults,
 * defensively coercing each field. Unknown values fall back to defaults.
 */
export function deserializeSettings(raw: string | null): SettingsState {
  if (!raw) return { ...DEFAULT_SETTINGS };
  let parsed: Partial<SettingsState>;
  try {
    parsed = JSON.parse(raw) as Partial<SettingsState>;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
  return {
    theme:
      parsed.theme === "dark" || parsed.theme === "light"
        ? parsed.theme
        : "auto",
    fontFamily:
      typeof parsed.fontFamily === "string" && parsed.fontFamily.trim()
        ? parsed.fontFamily
        : DEFAULT_SETTINGS.fontFamily,
    fontSize: clampNumber(
      typeof parsed.fontSize === "number"
        ? parsed.fontSize
        : DEFAULT_SETTINGS.fontSize,
      FONT_SIZE_MIN,
      FONT_SIZE_MAX,
    ),
    lineHeight: clampNumber(
      typeof parsed.lineHeight === "number"
        ? parsed.lineHeight
        : DEFAULT_SETTINGS.lineHeight,
      LINE_HEIGHT_MIN,
      LINE_HEIGHT_MAX,
    ),
    markdownEnabled:
      typeof parsed.markdownEnabled === "boolean"
        ? parsed.markdownEnabled
        : DEFAULT_SETTINGS.markdownEnabled,
    vimEnabled:
      typeof parsed.vimEnabled === "boolean"
        ? parsed.vimEnabled
        : DEFAULT_SETTINGS.vimEnabled,
    keybindingOverrides: coerceKeybindingOverrides(parsed.keybindingOverrides),
    customKeybindings: coerceCustomKeybindings(parsed.customKeybindings),
    tutorial: coerceTutorial(parsed.tutorial),
  };
}

function prefersDarkScheme(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-color-scheme: dark)").matches
  );
}

export class SettingsStore {
  state = $state<SettingsState>({ ...DEFAULT_SETTINGS });
  loaded = $state(false);

  private readonly getBackend: () => Promise<DatabaseBackend>;

  // Serialize writes so concurrent updates land in order.
  private writeChain: Promise<void> = Promise.resolve();
  /** Counts the changes made here, to notice one during a `refresh`. */
  private localChanges = 0;
  /** The stored settings object, as far as this window knows. */
  private stored: Record<string, unknown> = {};
  /** Changes that could not be written. Each goes out with the next write, but
   * only while the value it was meant to replace is still the stored one. */
  private unsaved: SettingsChange[] = [];

  constructor(getBackend: () => Promise<DatabaseBackend> = getDatabase) {
    this.getBackend = getBackend;
  }

  async load(): Promise<void> {
    try {
      const backend = await this.getBackend();
      const raw = await backend.getSettings(SETTINGS_DB_KEY);
      this.stored = parseSettingsObject(raw);
      this.state = deserializeSettings(raw);
    } catch {
      this.state = { ...DEFAULT_SETTINGS };
    } finally {
      this.applyKeybindings();
      this.loaded = true;
    }
  }

  /** Take over what was changed outside this window, except for settings changed
   * only here that could not be written yet. False, with the current settings
   * kept, if they cannot be read. */
  async refresh(): Promise<boolean> {
    try {
      const backend = await this.getBackend();
      let changes: number;
      let raw: string | null;
      do {
        changes = this.localChanges;
        await this.writeChain.catch(() => {});
        raw = await backend.getSettings(SETTINGS_DB_KEY);
      } while (changes !== this.localChanges);
      this.stored = parseSettingsObject(raw);
      this.unsaved = this.unsaved.filter((change) => isStillWanted(this.stored, change));
      const wanted = structuredClone(this.stored);
      applySettingsChanges(wanted, this.unsaved);
      const next = deserializeSettings(JSON.stringify(wanted));
      if (JSON.stringify(next) === JSON.stringify(this.state)) return true;
      this.state = next;
      this.applyKeybindings();
      return true;
    } catch (err) {
      console.warn("[settings] refresh failed:", err);
      return false;
    }
  }

  /** Push the current keybinding customization into the active registry. */
  applyKeybindings() {
    setKeybindingOverrides(
      this.state.keybindingOverrides,
      this.state.customKeybindings,
    );
  }

  /**
   * Display form of an action's effective shortcut, or `null` when it has
   * none. Reads the keybinding customization so a view showing it re-renders
   * when the user remaps the key. In a browser, keys the browser keeps for
   * itself (e.g. `Ctrl+t`) are never offered.
   */
  shortcutLabel(action: string, modes?: FocusMode[]): string | null {
    void this.state.keybindingOverrides;
    void this.state.customKeybindings;
    const binding = findShortcut(action, modes, { inBrowser: !isTauri() });
    return binding && formatBinding(binding);
  }

  /**
   * Persist the current state. Writes are serialized via writeChain. Where
   * several tabs share the database, only what is at `paths` is written, so
   * that a change to another setting made elsewhere is kept.
   */
  persist(paths: SettingPath[] = []): Promise<void> {
    this.localChanges++;
    const state = $state.snapshot(this.state) as SettingsState;
    const changes: SettingsChange[] = paths.map((path) => ({
      path,
      value: settingAt({ ...state }, path),
    }));
    this.writeChain = this.writeChain
      .catch((err) => {
        // Surface the previous failure so it isn't lost when chained writes
        // recover. We don't rethrow because subsequent writes should still
        // attempt persistence — a transient DB hiccup shouldn't permanently
        // disable saves for the rest of the session.
        console.warn("[settings] persistence failed:", err);
      })
      .then(async () => {
        const pending = [
          ...this.unsaved.filter(({ path }) => !changes.some((change) => covers(change, path))),
          ...changes,
        ];
        try {
          const backend = await this.getBackend();
          if (!backend.mergeSettings) {
            await backend.setSettings(SETTINGS_DB_KEY, JSON.stringify(state));
            this.stored = { ...state };
          } else if (pending.length > 0) {
            await backend.mergeSettings(SETTINGS_DB_KEY, pending);
          }
        } catch (err) {
          this.unsaved = pending.map((change) => ({
            expected: settingAt(this.stored, change.path),
            ...change,
          }));
          throw err;
        }
        this.unsaved = [];
        applySettingsChanges(this.stored, pending);
      });
    return this.writeChain;
  }

  update<K extends keyof SettingsState>(key: K, value: SettingsState[K]) {
    this.state[key] = value;
    void this.persist([[key]]);
  }

  /** Only what changed is written, so that a tab still at some step does not take
   * back that the tutorial was completed in another one. */
  updateTutorial(changes: Partial<TutorialState>) {
    this.state.tutorial = { ...this.state.tutorial, ...changes };
    void this.persist(
      (Object.keys(changes) as (keyof TutorialState)[]).map((key) => ["tutorial", key]),
    );
  }

  /**
   * Switch between dark and light. `auto` resolves through the OS color
   * scheme first, so the toggle always flips what is on screen.
   */
  toggleTheme() {
    const dark =
      this.state.theme === "dark" ||
      (this.state.theme === "auto" && prefersDarkScheme());
    this.update("theme", dark ? "light" : "dark");
  }

  private persistOverrides(signatures: string[]) {
    // An override still stored under a renamed signature would come back once
    // the one that replaced it is cleared.
    const renamed = Object.entries(RENAMED_BINDING_SIGNATURES)
      .filter(([, to]) => signatures.includes(to))
      .map(([from]) => from);
    void this.persist(
      [...signatures, ...renamed].map((signature) => ["keybindingOverrides", signature]),
    );
  }

  /**
   * Set (or, with `sequence === null`, disable) the override for a single
   * binding signature. Re-applies the active registry and persists.
   */
  setKeybindingOverride(signature: string, sequence: string | null) {
    this.state.keybindingOverrides = {
      ...this.state.keybindingOverrides,
      [signature]: sequence,
    };
    this.applyKeybindings();
    this.persistOverrides([signature]);
  }

  /**
   * Remove several overrides at once, restoring those bindings to their
   * defaults. Used to reset a single binding or a whole command (action group).
   */
  clearKeybindingOverrides(signatures: string[]) {
    const next = { ...this.state.keybindingOverrides };
    let changed = false;
    for (const sig of signatures) {
      if (Object.hasOwn(next, sig)) {
        delete next[sig];
        changed = true;
      }
    }
    if (!changed) return;
    this.state.keybindingOverrides = next;
    this.applyKeybindings();
    this.persistOverrides(signatures);
  }

  /** Append a brand-new user-defined binding. */
  addCustomKeybinding(binding: KeyBinding) {
    this.state.customKeybindings = [...this.state.customKeybindings, binding];
    this.applyKeybindings();
    void this.persist([["customKeybindings"]]);
  }

  /** Replace the custom binding at `index` (e.g. after remapping its key). */
  updateCustomKeybinding(index: number, binding: KeyBinding) {
    if (index < 0 || index >= this.state.customKeybindings.length) return;
    const next = [...this.state.customKeybindings];
    next[index] = binding;
    this.state.customKeybindings = next;
    this.applyKeybindings();
    void this.persist([["customKeybindings"]]);
  }

  /** Remove the custom binding at `index`. */
  removeCustomKeybinding(index: number) {
    if (index < 0 || index >= this.state.customKeybindings.length) return;
    this.state.customKeybindings = this.state.customKeybindings.filter(
      (_, i) => i !== index,
    );
    this.applyKeybindings();
    void this.persist([["customKeybindings"]]);
  }

  /** Drop every customization — both default overrides and added bindings. */
  resetAllKeybindings() {
    this.state.keybindingOverrides = {};
    this.state.customKeybindings = [];
    this.applyKeybindings();
    void this.persist([["keybindingOverrides"], ["customKeybindings"]]);
  }

  /** Restore every preference. Tutorial progress is not a preference, so it stays. */
  reset() {
    this.state = { ...DEFAULT_SETTINGS, tutorial: this.state.tutorial };
    this.applyKeybindings();
    void this.persist(
      (Object.keys(this.state) as (keyof SettingsState)[])
        .filter((key) => key !== "tutorial")
        .map((key) => [key]),
    );
  }
}

/**
 * Apply settings to the document root: theme attribute + CSS custom
 * properties for font family / size / line height. Returns nothing — call
 * inside an effect that re-runs when settings change.
 */
export function applySettingsToDocument(state: SettingsState) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = state.theme;
  root.style.setProperty("--app-font-family", state.fontFamily);
  root.style.setProperty("--app-font-size", `${state.fontSize}px`);
  root.style.setProperty("--app-line-height", String(state.lineHeight));
}

/**
 * Shared singleton. Components read reactive settings via `settingsStore.state`.
 * The root layout calls `await load()` on mount and applies values to the document.
 */
export const settingsStore = new SettingsStore();
