import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ReporterConfig } from "../types";

// Capture what the backend hands to Tauri: these methods are a naming contract
// with the Rust commands, so the command name and argument shape are the whole
// behaviour worth pinning (007-reporter-protocol.md).
const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined as never);
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const { TauriBackend } = await import("./tauri-backend");

const config: ReporterConfig = {
  reporter_id: "rep-1",
  name: "Minutes",
  deck_ids: ["deck-1"],
  command: "/opt/whisper",
  args: ["--model", "small"],
  env: { TOKEN: "abc" },
  deny: ["delete"],
  max_writes_per_min: 30,
  allowed_columns: ["col-1"],
};

describe("TauriBackend reporter surface", () => {
  let backend: InstanceType<typeof TauriBackend>;

  beforeEach(() => {
    invoke.mockClear();
    backend = new TauriBackend();
  });

  it("lists every registered reporter", async () => {
    await backend.listReporters();
    expect(invoke).toHaveBeenCalledWith("list_reporters");
  });

  it("adds and updates through distinct commands, passing the whole config", async () => {
    await backend.addReporter(config);
    expect(invoke).toHaveBeenCalledWith("add_reporter", { config });

    await backend.updateReporter(config);
    expect(invoke).toHaveBeenCalledWith("update_reporter", { config });
  });

  it("removes, starts, and stops by id", async () => {
    await backend.removeReporter("rep-1");
    expect(invoke).toHaveBeenCalledWith("remove_reporter", {
      reporterId: "rep-1",
    });

    await backend.startReporter("rep-1");
    expect(invoke).toHaveBeenCalledWith("start_reporter", {
      reporterId: "rep-1",
    });

    await backend.stopReporter("rep-1");
    expect(invoke).toHaveBeenCalledWith("stop_reporter", {
      reporterId: "rep-1",
    });
  });

  it("loads a deck's columns, cards, and tags in one snapshot command", async () => {
    await backend.getDeckSnapshot("deck-1");
    expect(invoke).toHaveBeenCalledWith("get_deck_snapshot", { deckId: "deck-1" });
  });

  it("maps the activity operations to Tauri commands", async () => {
    await backend.listActivity("deck-1", null, 500);
    expect(invoke).toHaveBeenCalledWith("list_activity", {
      deckId: "deck-1",
      cardId: null,
      limit: 500,
    });

    await backend.restoreChanges(["c1"], { content: "now" });
    expect(invoke).toHaveBeenCalledWith("restore_changes", {
      changeIds: ["c1"],
      confirmed: { content: "now" },
    });

    const steps = [{ kind: "delete_card", card_id: "card-1" }];
    await backend.applyRestoreSteps(steps);
    expect(invoke).toHaveBeenCalledWith("apply_restore_steps", { steps });
  });

  it("lists running reporters", async () => {
    await backend.listRunningReporters();
    expect(invoke).toHaveBeenCalledWith("list_running_reporters");
  });

  it("maps owner-scoped GUI edit commands to Tauri commands", async () => {
    await backend.acquireCardLock("card-1", "gui:session");
    expect(invoke).toHaveBeenCalledWith("acquire_card_lock", {
      id: "card-1",
      holder: "gui:session",
    });

    await backend.updateCardContentCasOwned(
      "card-1",
      "gui:session",
      "edited",
      "2026-01-01T00:00:00Z",
    );
    expect(invoke).toHaveBeenCalledWith("update_card_content_cas_owned", {
      id: "card-1",
      holder: "gui:session",
      content: "edited",
      expectedUpdatedAt: "2026-01-01T00:00:00Z",
    });

    await backend.updateCardContentCasAndRelease(
      "card-1",
      "gui:session",
      "edited",
      "2026-01-01T00:00:00Z",
    );
    expect(invoke).toHaveBeenCalledWith("update_card_content_cas_and_release", {
      id: "card-1",
      holder: "gui:session",
      content: "edited",
      expectedUpdatedAt: "2026-01-01T00:00:00Z",
    });
  });
});
