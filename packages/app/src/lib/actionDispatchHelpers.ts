import type { DeckData } from "./deckData.svelte";
import type { FocusManager } from "./focusManager.svelte";
import { settingsStore } from "./settings.svelte";

/** Text of a rejected effect. Tauri commands reject with a plain `{ message }`. */
function errorText(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : String(error);
}

/**
 * Handles actions that are independent of the current column/card focus mode.
 * Mode-specific board actions remain in ActionDispatcher.
 */
export function executeGlobalAction(
  action: string,
  data: DeckData,
  focus: FocusManager,
): boolean | Promise<boolean> {
  switch (action) {
    case "showCommandPalette":
      focus.openPalette("command");
      return true;
    case "showDeckPalette":
      focus.openPalette("deck");
      return true;
    case "showColumnPalette":
      focus.openPalette("column");
      return true;
    case "openTagFilter":
      focus.openPalette("tag");
      return true;
    case "showTrashPalette":
      focus.openPalette("trash");
      return true;
    case "showActivity":
      focus.openActivity();
      return true;
    case "newDeck":
      return data.createDeck().then(() => true);
    case "showSettings":
      focus.showSettings = true;
      return true;
    case "toggleTheme":
      settingsStore.toggleTheme();
      return true;
    case "showKeybindings":
      focus.showKeybindings = true;
      return true;
    case "showAbout":
      focus.showAbout = true;
      return true;
    case "showReporters":
      focus.showReporters = true;
      return true;
    case "clearTagFilter":
      data.clearTagFilter();
      return true;
    case "reloadDeck":
      // A same-deck reload can drop the focused column/card, and the
      // loadedDeckId clamp effect only runs when the deck id changes.
      return data.reloadDeck().then((committed) => {
        if (committed) focus.clampToLoadedDeck();
        return true;
      });
    case "undo":
      // Undo/redo can shrink the column/card lists under the focused index;
      // clamp it so a stale index is never sent as an insert/move position.
      return data.history
        .undo()
        .then(
          () => true,
          (error) => {
            data.error = `Failed to undo: ${errorText(error)}`;
            return true;
          },
        )
        .finally(() => focus.clampToCurrentDeck());
    case "redo":
      return data.history
        .redo()
        .then(
          () => true,
          (error) => {
            data.error = `Failed to redo: ${errorText(error)}`;
            return true;
          },
        )
        .finally(() => focus.clampToCurrentDeck());
    default:
      return false;
  }
}
