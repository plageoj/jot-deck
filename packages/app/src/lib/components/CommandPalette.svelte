<script lang="ts">
  import { COMMANDS } from "#lib/commands.ts";
  import type { FocusMode } from "#lib/keybindings.ts";
  import { settingsStore } from "#lib/settings.svelte.ts";
  import PaletteDialog, { type PaletteItem } from "./PaletteDialog.svelte";

  interface Props {
    /** Focus the palette returns to; shortcuts are shown for this mode. */
    mode: FocusMode;
    onExecute: (action: string) => void;
    onClose: () => void;
  }

  let { mode, onExecute, onClose }: Props = $props();

  const items: PaletteItem[] = $derived(
    COMMANDS.filter((cmd) => cmd.modes?.includes(mode) ?? true).map((cmd) => ({
      id: cmd.id,
      label: cmd.label,
      shortcut: settingsStore.shortcutLabel(cmd.action, [mode]) ?? cmd.fixedShortcut,
    })),
  );

  const actionById = new Map(COMMANDS.map((cmd) => [cmd.id, cmd.action]));

  function handleSelect(item: PaletteItem) {
    const action = actionById.get(item.id);
    if (action) onExecute(action);
  }
</script>

<PaletteDialog
  {items}
  placeholder="Type a command..."
  emptyMessage="No matching commands"
  onSelect={handleSelect}
  {onClose}
/>
