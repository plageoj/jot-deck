import { describe, expect, it, vi } from "vitest";
import { DeckSwitch } from "./deckSwitch";

describe("DeckSwitch", () => {
  it("allows a choice once the deck was left", async () => {
    const choice = new DeckSwitch(async () => true).choose();
    expect(await choice.mayOpen()).toBe(true);
    expect(choice.isLast()).toBe(true);
  });

  it.each([
    ["does not succeed", async () => false],
    ["throws", () => Promise.reject(new Error("failed"))],
  ])("refuses it if leaving %s, and tries again next time", async (_how, fail) => {
    const leaveDeck = vi.fn<() => Promise<boolean>>().mockImplementationOnce(fail);
    leaveDeck.mockResolvedValue(true);
    const deckSwitch = new DeckSwitch(leaveDeck);
    expect(await deckSwitch.choose().mayOpen()).toBe(false);
    expect(await deckSwitch.choose().mayOpen()).toBe(true);
  });

  it("leaves once for several choices, and allows only the last", async () => {
    let finish = (_hasLeft: boolean) => {};
    const leaveDeck = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const deckSwitch = new DeckSwitch(leaveDeck);
    const first = deckSwitch.choose();
    const answers = [first.mayOpen(), deckSwitch.choose().mayOpen()];
    finish(true);
    expect(await Promise.all(answers)).toEqual([false, true]);
    expect(leaveDeck).toHaveBeenCalledOnce();
    // It does not end an edit that began since.
    expect(await first.mayOpen()).toBe(false);
    expect(leaveDeck).toHaveBeenCalledOnce();
  });
});
