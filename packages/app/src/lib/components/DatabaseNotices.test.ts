import { render, screen } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DatabaseStatus } from "#lib/db/db-protocol.ts";
import { webDatabaseStatus } from "#lib/db/web-database-status.svelte.ts";
import DatabaseNotices from "./DatabaseNotices.svelte";

const saved: DatabaseStatus = { persistent: true, blocked: null, openFailure: null, outdated: null };

function show(status: Partial<DatabaseStatus> | null) {
  webDatabaseStatus.current = status && { ...saved, ...status };
  return render(DatabaseNotices, { props: { deckName: "Mine" } });
}

afterEach(() => {
  webDatabaseStatus.current = null;
  vi.unstubAllEnvs();
});

describe("DatabaseNotices", () => {
  it.each([null, {}])("shows nothing while there is nothing to say (%o)", (status) => {
    const { container } = show(status);
    expect(container.textContent?.trim()).toBe("");
  });

  it("names the deck of the tab that does not respond, and offers no reload", () => {
    show({ blocked: { reason: "unresponsive", deckName: "Work" } });
    expect(screen.getByRole("alert").textContent?.trim()).toBe(
      `Saving is paused. Another Jot Deck tab ("Work") isn't responding. ` +
        "Switch to that tab or close it to continue.",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("does without the name when it is unknown", () => {
    show({ blocked: { reason: "outdated", deckName: null } });
    expect(screen.getByRole("alert").textContent).toContain(
      "Another Jot Deck tab runs an older version of Jot Deck.",
    );
  });

  it("says when the database does not open, and why once it gave up", () => {
    const { unmount } = show({ openFailure: { message: "Disk full.", isRetrying: true } });
    expect(screen.getByRole("alert").textContent).toContain("is trying again");
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    show({ openFailure: { message: "Disk full.", isRetrying: false } });
    expect(screen.getByRole("alert").textContent).toMatch(
      /could not open its database: Disk full\.\s+Copy any unsaved text, then reload/,
    );
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("asks an outdated tab to reload", () => {
    show({ outdated: "still-saving" });
    expect(screen.getByRole("status").textContent).toContain("Save what you are editing");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  });

  it("warns when an outdated tab can no longer save", () => {
    show({ outdated: "cut-off" });
    expect(screen.getByRole("alert").textContent).toContain("Copy any unsaved text");
  });

  it("says that nothing is saved, except in the demo with its own banner", () => {
    const { unmount } = show({ persistent: false });
    expect(screen.getByRole("note").textContent).toContain("Notes are not saved in this tab.");
    unmount();
    vi.stubEnv("VITE_JOT_DECK_DEMO", "1");
    show({ persistent: false });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("passes the name of the deck on screen to other tabs", async () => {
    const { rerender } = show({});
    const onChange = vi.fn();
    webDatabaseStatus.onDeckNameChange = onChange;
    expect(webDatabaseStatus.deckName).toBe("Mine");
    await rerender({ deckName: "Renamed" });
    await rerender({ deckName: "Renamed" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith("Renamed");
  });
});
