import { afterEach, describe, expect, it } from "vitest";
import { measureTarget, placeCoachmark, type Box } from "./layout";

const SIZE = { width: 300, height: 200 };
const VIEW = { width: 1000, height: 700 };
const box = (left: number, top: number, width: number, height: number): Box => ({
  left,
  top,
  width,
  height,
});

describe("placeCoachmark", () => {
  it.each([
    ["right of the target", box(100, 50, 200, 100), { left: 316, top: 50 }],
    ["left when the right side is full", box(700, 50, 250, 100), { left: 384, top: 50 }],
    ["below a wide target", box(100, 50, 800, 100), { left: 100, top: 166 }],
    ["above a wide target at the bottom", box(100, 550, 800, 100), { left: 100, top: 334 }],
    ["in the corner when nothing fits", box(0, 0, 1000, 700), { left: 688, top: 488 }],
    ["inside the window beside a low target", box(100, 650, 200, 40), { left: 316, top: 488 }],
  ])("goes %s", (_name, target, expected) => {
    expect(placeCoachmark(target, SIZE, VIEW, false)).toEqual(expected);
  });

  it("without a target, centers for reading and otherwise clears the board", () => {
    expect(placeCoachmark(null, SIZE, VIEW, true)).toEqual({ left: 350, top: 250 });
    expect(placeCoachmark(null, SIZE, VIEW, false)).toEqual({ left: 688, top: 488 });
  });

  it("keeps the top left corner visible in a window that is too small", () => {
    expect(placeCoachmark(null, SIZE, { width: 200, height: 100 }, true)).toEqual({
      left: 12,
      top: 12,
    });
  });
});

describe("measureTarget", () => {
  afterEach(() => (document.body.innerHTML = ""));

  function place(selector: string, b: Box) {
    document.querySelector(selector)!.getBoundingClientRect = () => b as DOMRect;
  }

  it("cuts the target to what its scroll containers show", () => {
    document.body.innerHTML = `<div class="deck"><div data-column-id="c"><div class="column-header"></div><div class="cards"><div data-card-id="k"></div></div></div></div>`;
    place(".deck", box(0, 50, 1000, 600));
    place(".cards", box(10, 100, 200, 500));
    place("[data-card-id]", box(10, 80, 200, 100));
    place("[data-column-id]", box(-100, 50, 200, 600));
    place(".column-header", box(10, 50, 200, 50));
    expect(measureTarget({ kind: "card", id: "k" })).toEqual(box(10, 100, 200, 80));
    expect(measureTarget({ kind: "column", id: "c" })).toEqual(box(0, 50, 100, 600));
    expect(measureTarget({ kind: "columnHeader", id: "c" })).toEqual(box(10, 50, 200, 50));
    // Scrolled above the column's visible part.
    place("[data-card-id]", box(10, -50, 200, 100));
    expect(measureTarget({ kind: "card", id: "k" })).toBeNull();
    expect(measureTarget({ kind: "card", id: "gone" })).toBeNull();
  });
});
