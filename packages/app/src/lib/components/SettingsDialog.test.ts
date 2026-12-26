import { fireEvent, render, screen } from "@testing-library/svelte";
import { beforeAll, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "#lib/settings.svelte.ts";
import SettingsDialog from "./SettingsDialog.svelte";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});

it("starts the tutorial from the Help section", async () => {
  const onStartTutorial = vi.fn();
  render(SettingsDialog, {
    props: {
      settings: DEFAULT_SETTINGS,
      onUpdate: vi.fn(),
      onReset: vi.fn(),
      onOpenKeybindings: vi.fn(),
      onOpenAbout: vi.fn(),
      onStartTutorial,
      onClose: vi.fn(),
    },
  });
  await fireEvent.click(screen.getByRole("button", { name: "Start tutorial" }));
  expect(onStartTutorial).toHaveBeenCalledOnce();
});
