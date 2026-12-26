import { fireEvent, render, screen } from "@testing-library/svelte";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import McpColumnsDialog from "./McpColumnsDialog.svelte";
import type { Column } from "#lib/types.ts";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});

function column(id: string, name: string, isPrivate = false): Column {
  return {
    id,
    deck_id: "01DECK",
    name,
    position: 0,
    description: null,
    private: isPrivate,
    created_at: "",
    updated_at: "",
    deleted_at: null,
  };
}

const COLUMNS = [column("01A", "Inbox"), column("01B", "Diary", true), column("01C", "Todo")];

const checkbox = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const copyButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Copy config" });

describe("McpColumnsDialog", () => {
  let writeText: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  function renderDialog(result: string | null = "{}") {
    const getMcpConfig = vi.fn(async (_ids: string[]) => result);
    const { rerender, unmount } = render(McpColumnsDialog, {
      props: { columns: COLUMNS, getMcpConfig, onClose: vi.fn() },
    });
    return { getMcpConfig, rerender, unmount };
  }

  it("focuses the first column and says that creating columns is disabled", () => {
    renderDialog();
    expect(document.activeElement).toBe(checkbox("Inbox"));
    expect(screen.getByText(/cannot create new\s+columns/)).toBeTruthy();
  });

  it("copies a config limited to the picked columns, in deck order", async () => {
    const { getMcpConfig } = renderDialog('{"mcpServers":{}}');
    await fireEvent.click(checkbox("Todo"));
    await fireEvent.click(checkbox("Inbox"));
    await fireEvent.click(copyButton());
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('{"mcpServers":{}}'));
    expect(getMcpConfig).toHaveBeenCalledWith(["01A", "01C"]);
    expect(await screen.findByRole("button", { name: "Copied!" })).toBeTruthy();
  });

  it("cannot copy without a column", async () => {
    renderDialog();
    expect(copyButton().disabled).toBe(true);
    await fireEvent.click(checkbox("Inbox"));
    expect(copyButton().disabled).toBe(false);
    await fireEvent.click(checkbox("Inbox"));
    expect(copyButton().disabled).toBe(true);
  });

  it("does not offer private columns, even ones made private after picking", async () => {
    const { rerender } = renderDialog();
    expect(checkbox("Diary (private)").disabled).toBe(true);
    await fireEvent.click(checkbox("Inbox"));
    await rerender({ columns: [column("01A", "Inbox", true), COLUMNS[2]] });
    expect(copyButton().disabled).toBe(true);
  });

  it("copies nothing when the config cannot be generated", async () => {
    renderDialog(null);
    await fireEvent.click(checkbox("Inbox"));
    await fireEvent.click(copyButton());
    expect((await screen.findByRole("alert")).textContent).toContain("Nothing was copied");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies nothing when the selection changes while the config is generated", async () => {
    const { getMcpConfig } = renderDialog();
    let finish = (_snippet: string) => {};
    getMcpConfig.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    await fireEvent.click(checkbox("Inbox"));
    await fireEvent.click(copyButton());
    await fireEvent.click(checkbox("Todo"));
    // A second submit while the first is pending is ignored.
    await fireEvent.click(copyButton());
    expect(getMcpConfig).toHaveBeenCalledTimes(1);
    finish("{}");
    expect((await screen.findByRole("alert")).textContent).toContain("selection changed");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies nothing when closed while the config is generated", async () => {
    const { getMcpConfig, unmount } = renderDialog();
    let finish = (_snippet: string) => {};
    const generated = new Promise<string>((resolve) => (finish = resolve));
    getMcpConfig.mockReturnValueOnce(generated);
    await fireEvent.click(checkbox("Inbox"));
    await fireEvent.click(copyButton());
    unmount();
    finish("{}");
    await generated;
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("warns when the selection changes during the clipboard write", async () => {
    let finish = () => {};
    writeText.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
    renderDialog();
    await fireEvent.click(checkbox("Inbox"));
    await fireEvent.click(copyButton());
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    await fireEvent.click(checkbox("Todo"));
    finish();
    expect((await screen.findByRole("alert")).textContent).toContain("copy again");
    expect(screen.queryByRole("button", { name: "Copied!" })).toBeNull();
  });

  it("reports a failed clipboard write", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    renderDialog();
    await fireEvent.click(checkbox("Inbox"));
    await fireEvent.click(copyButton());
    expect((await screen.findByRole("alert")).textContent).toContain("clipboard");
  });
});
