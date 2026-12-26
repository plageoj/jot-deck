import { fireEvent, render, screen } from "@testing-library/svelte";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import KeybindingsDialog from "./KeybindingsDialog.svelte";
import { DEFAULT_SETTINGS, settingsStore } from "#lib/settings.svelte.ts";
import { setKeybindingOverrides } from "#lib/keybindings.ts";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});

function renderOn(platform: string) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  vi.spyOn(settingsStore, "persist").mockResolvedValue();
  render(KeybindingsDialog, { props: { onClose: vi.fn() } });
}

afterEach(() => {
  settingsStore.state = { ...DEFAULT_SETTINGS };
  setKeybindingOverrides({});
  vi.restoreAllMocks();
});

/** Start recording a new binding and press `key` in the capture box. */
async function record(key: string, init: KeyboardEventInit) {
  await fireEvent.click(screen.getByText("Set key"));
  const box = screen.getByRole("textbox", { name: "Press keys to bind", hidden: true });
  const notPrevented = await fireEvent.keyDown(box, { key, ...init });
  return { box, prevented: !notPrevented };
}

describe("KeybindingsDialog recorder", () => {
  it("records Cmd as Ctrl on macOS and shows ⌘", async () => {
    renderOn("MacIntel");
    const { box, prevented } = await record("e", { metaKey: true });
    expect(prevented).toBe(true);
    expect(box.textContent?.trim()).toBe("⌘e");
    await fireEvent.click(screen.getByText("Add"));
    expect(settingsStore.state.customKeybindings.map((b) => b.sequence)).toEqual(["Ctrl+e"]);
  });

  it("does not record macOS system keys or keep them from the OS", async () => {
    renderOn("MacIntel");
    const { box, prevented } = await record("q", { metaKey: true });
    expect(prevented).toBe(false);
    expect(box.textContent?.trim()).toBe("Press keys…");
  });

  it("does not record Win / Super combos elsewhere", async () => {
    renderOn("Win32");
    const { box } = await record("e", { metaKey: true });
    expect(box.textContent?.trim()).toBe("Press keys…");
  });

  it("shows ⌘ for default bindings that accept Cmd, Ctrl for the others", () => {
    renderOn("MacIntel");
    expect(screen.getByText("⌘n")).toBeTruthy();
    expect(screen.getByText("Ctrl+u")).toBeTruthy();
    expect(screen.queryByText("Ctrl+n")).toBeNull();
  });
});
