import { afterEach, describe, expect, it, vi } from "vitest";
import { isMac } from "./platform";

afterEach(() => vi.restoreAllMocks());

describe("isMac", () => {
  it.each([
    ["MacIntel", true],
    ["Win32", false],
    ["Linux x86_64", false],
    ["", false],
  ])("%s → %s", (platform, expected) => {
    expect(isMac(platform)).toBe(expected);
  });

  it("reads navigator.platform by default", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    expect(isMac()).toBe(true);
  });
});
