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

/** The capture box, whichever row it is recording for. */
function captureBox() {
  return screen.getByRole("textbox", { name: "Press keys to bind", hidden: true });
}

describe("KeybindingsDialog conflicts on macOS", () => {
  it("names the taken key with ⌘ when recording it with Cmd", async () => {
    renderOn("MacIntel");
    await record("n", { metaKey: true });
    const message = screen.getByText(/already bound to/);
    expect(message.querySelector("kbd")?.textContent).toBe("⌘n");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add", hidden: true }).disabled).toBe(true);
  });

  it("names a Ctrl-only key with Ctrl", async () => {
    renderOn("MacIntel");
    await fireEvent.click(screen.getByText("⌘n"));
    await fireEvent.keyDown(captureBox(), { key: "u", ctrlKey: true });
    expect(screen.getByText(/already bound to/).querySelector("kbd")?.textContent).toBe("Ctrl+u");
  });

  it("warns about a binding that starts with the recorded key", async () => {
    renderOn("MacIntel");
    await record("g", {});
    expect(screen.getAllByText(/overlaps/).length).toBeGreaterThan(0);
  });
});

describe("KeybindingsDialog remap", () => {
  it("remaps a default key with Cmd and stores it as Ctrl", async () => {
    renderOn("MacIntel");
    await fireEvent.click(screen.getByText("⌘n"));
    const box = captureBox();
    await fireEvent.keyDown(box, { key: "Meta", metaKey: true });
    await fireEvent.keyDown(box, { key: "e", metaKey: true });
    expect(box.textContent?.trim()).toBe("⌘e");
    await fireEvent.click(screen.getByTitle("Apply"));
    expect(Object.values(settingsStore.state.keybindingOverrides)).toEqual(["Ctrl+e"]);
    expect(screen.getByText("⌘e")).toBeTruthy();
  });

  it("shows Ctrl when a Ctrl-only key is recorded again with Cmd", async () => {
    renderOn("MacIntel");
    await fireEvent.click(screen.getByText("Ctrl+u"));
    const box = captureBox();
    await fireEvent.keyDown(box, { key: "u", metaKey: true });
    expect(box.textContent?.trim()).toBe("Ctrl+u");
    await fireEvent.click(screen.getByTitle("Apply"));
    expect(screen.getByText("Ctrl+u")).toBeTruthy();
  });

  it("leaves the key as it was on Escape", async () => {
    renderOn("MacIntel");
    await fireEvent.click(screen.getByText("⌘n"));
    await fireEvent.keyDown(captureBox(), { key: "Escape" });
    expect(screen.getByText("⌘n")).toBeTruthy();
    expect(settingsStore.state.keybindingOverrides).toEqual({});
  });

  it("shows conflicts while remapping an added binding", async () => {
    settingsStore.state = {
      ...DEFAULT_SETTINGS,
      customKeybindings: [
        { sequence: "Ctrl+e", action: "undo", modes: ["column", "card"], description: "Undo" },
      ],
    };
    renderOn("MacIntel");
    await fireEvent.click(screen.getByText("⌘e"));
    await fireEvent.keyDown(captureBox(), { key: "n", metaKey: true });
    expect(screen.getByText(/already bound to/)).toBeTruthy();
  });
});
