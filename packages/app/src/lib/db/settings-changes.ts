/** Partial changes to a stored settings object, as the database and the tab that
 * made them apply them. */

import type { SettingsChange } from "./types";

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

/** Unreadable JSON counts as empty, like when the settings are loaded. */
export function parseSettingsObject(json: string | null): JsonObject {
  try {
    return asObject(JSON.parse(json ?? "{}"));
  } catch {
    return {};
  }
}

export function settingAt(settings: JsonObject, path: string[]): unknown {
  return path.reduce<unknown>((value, name) => asObject(value)[name], settings);
}

/** Whether the setting still has the value that the change was meant to replace. */
export function isStillWanted(settings: JsonObject, change: SettingsChange): boolean {
  if (!("expected" in change)) return true;
  return JSON.stringify(settingAt(settings, change.path)) === JSON.stringify(change.expected);
}

export function applySettingsChanges(settings: JsonObject, changes: SettingsChange[]): void {
  // Decided up front: one of the changes can alter what another one expects.
  const wanted = changes.filter((change) => isStillWanted(settings, change));
  for (const change of wanted) {
    let target = settings;
    for (const name of change.path.slice(0, -1)) {
      const child = { ...asObject(target[name]) };
      target[name] = child;
      target = child;
    }
    const name = change.path[change.path.length - 1];
    if (change.value === undefined) delete target[name];
    else target[name] = change.value;
  }
}
