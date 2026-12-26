import type { StepTarget } from "./steps";

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Size {
  width: number;
  height: number;
}

/** Space between the coachmark and its target. */
const GAP = 16;
/** Space kept to the window edges. */
const MARGIN = 12;

function intersect(a: Box, b: Box): Box | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const width = Math.min(a.left + a.width, b.left + b.width) - left;
  const height = Math.min(a.top + a.height, b.top + b.height) - top;
  return width > 0 && height > 0 ? { left, top, width, height } : null;
}

function boxOf(element: Element): Box {
  const { left, top, width, height } = element.getBoundingClientRect();
  return { left, top, width, height };
}

function findTarget(target: StepTarget): Element | null {
  switch (target.kind) {
    case "card":
      return document.querySelector(`[data-card-id="${target.id}"]`);
    case "column":
      return document.querySelector(`[data-column-id="${target.id}"]`);
    case "columnHeader":
      return document.querySelector(`[data-column-id="${target.id}"] .column-header`);
  }
}

/** The part of the target on screen, or `null` when it is gone or scrolled away. */
export function measureTarget(target: StepTarget): Box | null {
  const element = findTarget(target);
  if (!element) return null;
  let box = intersect(boxOf(element), {
    left: 0,
    top: 0,
    width: window.innerWidth,
    height: window.innerHeight,
  });
  // The scroll containers cut the target off before the window does.
  for (const selector of [".cards", ".deck"]) {
    const container = element.closest(selector);
    if (box && container) box = intersect(box, boxOf(container));
  }
  return box;
}

/**
 * Where to put the coachmark: beside the target, else below or above it, else
 * in the bottom-right corner. Without a target it goes to the center for a
 * step to read, and to the corner when the user needs to see the board.
 */
export function placeCoachmark(
  target: Box | null,
  size: Size,
  viewport: Size,
  center: boolean,
): { left: number; top: number } {
  const maxLeft = Math.max(MARGIN, viewport.width - size.width - MARGIN);
  const maxTop = Math.max(MARGIN, viewport.height - size.height - MARGIN);
  const clamp = (value: number, max: number) => Math.min(Math.max(value, MARGIN), max);
  if (!target) {
    return center
      ? {
          left: clamp((viewport.width - size.width) / 2, maxLeft),
          top: clamp((viewport.height - size.height) / 2, maxTop),
        }
      : { left: maxLeft, top: maxTop };
  }
  const right = target.left + target.width + GAP;
  if (right <= maxLeft) return { left: right, top: clamp(target.top, maxTop) };
  const left = target.left - GAP - size.width;
  if (left >= MARGIN) return { left, top: clamp(target.top, maxTop) };
  const below = target.top + target.height + GAP;
  if (below <= maxTop) return { left: clamp(target.left, maxLeft), top: below };
  const above = target.top - GAP - size.height;
  if (above >= MARGIN) return { left: clamp(target.left, maxLeft), top: above };
  return { left: maxLeft, top: maxTop };
}
