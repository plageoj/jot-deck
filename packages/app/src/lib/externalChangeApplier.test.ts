import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExternalChangeApplier } from "./externalChangeApplier";

let isFree: boolean;
/** Finishes the reload under way, which then asks whether it may show it. */
let finish: ((isLoaded?: boolean) => boolean)[];
const apply = vi.fn(
  (mayApply: () => boolean) =>
    new Promise<boolean>((resolve) => {
      finish.push((isLoaded = true) => {
        const answer = mayApply();
        resolve(isLoaded);
        return answer;
      });
    }),
);
let applier: ExternalChangeApplier;
const settle = () => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  isFree = true;
  finish = [];
  apply.mockClear();
  applier = new ExternalChangeApplier({ isFree: () => isFree, apply });
});

describe("ExternalChangeApplier", () => {
  it("covers all changes during a reload with one more", async () => {
    for (const tick of [1, 2, 3]) void applier.update(tick);
    expect(apply).toHaveBeenCalledOnce();
    finish[0]();
    await settle();
    expect(apply).toHaveBeenCalledTimes(2);
    finish[1]();
    await settle();
    void applier.update(3);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("waits while the user is busy", async () => {
    isFree = false;
    await applier.update(1);
    expect(apply).not.toHaveBeenCalled();
    isFree = true;
    void applier.update(1);
    expect(apply).toHaveBeenCalledOnce();
  });

  it("repeats a reload that the user got in the way of", async () => {
    void applier.update(1);
    isFree = false;
    expect(finish[0]()).toBe(false);
    await settle();
    expect(apply).toHaveBeenCalledOnce();
    isFree = true;
    void applier.update(1);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(finish[1]()).toBe(true);
  });

  it("repeats a failed reload, but not until it is called again", async () => {
    void applier.update(1);
    finish[0](false);
    await settle();
    expect(apply).toHaveBeenCalledOnce();
    void applier.update(1);
    expect(apply).toHaveBeenCalledTimes(2);
    finish[1]();
    await settle();
    void applier.update(1);
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it("loads a change that arrived during a failed reload", async () => {
    void applier.update(1);
    void applier.update(2);
    finish[0](false);
    await settle();
    expect(apply).toHaveBeenCalledTimes(2);
  });
});
