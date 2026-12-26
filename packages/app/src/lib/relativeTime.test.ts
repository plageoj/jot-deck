import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relativeTime } from "./relativeTime";

describe("relativeTime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-10T00:00:00Z"));
  });
  afterEach(() => void vi.useRealTimers());

  it.each([
    ["2026-01-09T23:59:50Z", "10s ago"],
    ["2026-01-09T23:55:00Z", "5m ago"],
    ["2026-01-09T21:00:00Z", "3h ago"],
    ["2026-01-07T00:00:00Z", "3d ago"],
    ["", ""],
    ["not a date", ""],
  ])("%s reads as %j", (iso, text) => {
    expect(relativeTime(iso)).toBe(text);
  });
});
