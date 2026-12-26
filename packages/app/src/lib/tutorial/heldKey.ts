/** Keys that move focus out of the tutorial's own UI and mean something on the board. */
const HANDED_OVER = new Set(["Enter", " ", "Escape"]);

/**
 * Call when a key is pressed in the tutorial's UI. Until it is released, its
 * repeats are dropped: the press may move focus to the board or close the UI,
 * and a key still held down must not go on to act on the user's cards.
 */
export function swallowRepeats(pressed: KeyboardEvent): void {
  if (pressed.repeat || !HANDED_OVER.has(pressed.key)) return;
  const stop = () => {
    window.removeEventListener("keydown", onKeydown, true);
    window.removeEventListener("keyup", onKeyup, true);
  };
  const onKeydown = (event: KeyboardEvent) => {
    if (event === pressed) return;
    if (!event.repeat) {
      // The release was missed, e.g. in another window.
      if (event.key === pressed.key) stop();
      return;
    }
    if (event.key !== pressed.key) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onKeyup = (event: KeyboardEvent) => {
    if (event.key === pressed.key) stop();
  };
  window.addEventListener("keydown", onKeydown, true);
  window.addEventListener("keyup", onKeyup, true);
}
