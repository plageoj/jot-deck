import { afterEach, expect, it, vi } from "vitest";
import { swallowRepeats } from "./heldKey";

const board = vi.fn();
window.addEventListener("keydown", board);
afterEach(() => {
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
  board.mockClear();
});

function press(key: string, repeat = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
}

it("drops the repeats of a held key until it is released", () => {
  swallowRepeats(new KeyboardEvent("keydown", { key: "Enter" }));
  expect(press("Enter", true).defaultPrevented).toBe(true);
  expect(board).not.toHaveBeenCalled();
  press("j", true);
  expect(board).toHaveBeenCalledOnce();
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
  press("Enter", true);
  expect(board).toHaveBeenCalledTimes(2);
});

it("lets a new press through even when the release was missed", () => {
  swallowRepeats(new KeyboardEvent("keydown", { key: "Enter" }));
  press("Enter");
  press("Enter", true);
  expect(board).toHaveBeenCalledTimes(2);
});

it("ignores keys that stay within the tutorial", () => {
  swallowRepeats(new KeyboardEvent("keydown", { key: "Tab" }));
  press("Tab", true);
  expect(board).toHaveBeenCalledOnce();
});
