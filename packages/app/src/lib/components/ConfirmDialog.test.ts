import { fireEvent, render, screen } from "@testing-library/svelte";
import { beforeAll, expect, it, vi } from "vitest";
import ConfirmDialog from "./ConfirmDialog.svelte";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});

function open() {
  const onConfirm = vi.fn();
  const onClose = vi.fn();
  render(ConfirmDialog, { props: { title: "Delete", message: "Sure?", onConfirm, onClose } });
  return { onConfirm, onClose };
}

it("leaves Enter to the focused button", async () => {
  const { onConfirm, onClose } = open();
  const cancel = screen.getByRole("button", { name: "Cancel" });
  cancel.focus();
  // Not prevented, so the browser goes on to click the button.
  expect(await fireEvent.keyDown(cancel, { key: "Enter" })).toBe(true);
  expect(onConfirm).not.toHaveBeenCalled();
  await fireEvent.click(cancel);
  expect(onConfirm).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

it("confirms on Enter when no button has focus", async () => {
  const { onConfirm } = open();
  await fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
  expect(onConfirm).toHaveBeenCalledOnce();
});
