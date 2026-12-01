import { fireEvent, render } from "@testing-library/svelte";
import { describe, it, expect, vi } from "vitest";
import Column from "./Column.svelte";
import type { Column as ColumnModel } from "#lib/types.ts";

const column: ColumnModel = {
  id: "col-1",
  deck_id: "deck-1",
  name: "Inbox",
  position: 0,
  description: null,
  private: false,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  deleted_at: null,
};

function renderColumn(columnNumber?: number) {
  const { container } = render(Column, {
    props: { column, columnNumber, cards: [] },
  });
  return container.querySelector<HTMLElement>("kbd.column-number");
}

describe("Column number badge", () => {
  it.each([1, 9])("shows the g-jump hint for column %i", (n) => {
    const badge = renderColumn(n);
    expect(badge?.textContent).toBe(String(n));
    expect(badge?.title).toBe(`g ${n}: Focus this column`);
  });

  it("hides the badge from column 10 on, since there is no g-jump for it", () => {
    expect(renderColumn(10)).toBeNull();
  });

  it("hides the badge when no column number is given", () => {
    expect(renderColumn()).toBeNull();
  });
});

describe("Column header double-click", () => {
  function renderWithRename() {
    const onRenameColumn = vi.fn();
    const { container } = render(Column, {
      props: { column, cards: [], onAddCard: () => {}, onRenameColumn },
    });
    return { container, onRenameColumn };
  }

  it("opens rename when the header is double-clicked", async () => {
    const { container, onRenameColumn } = renderWithRename();
    await fireEvent.dblClick(container.querySelector(".column-name")!);
    expect(onRenameColumn).toHaveBeenCalledOnce();
  });

  it("ignores double-clicks on the add-card button", async () => {
    const { container, onRenameColumn } = renderWithRename();
    await fireEvent.dblClick(container.querySelector(".add-card")!);
    expect(onRenameColumn).not.toHaveBeenCalled();
  });

  it("ignores double-clicks outside the header", async () => {
    const { container, onRenameColumn } = renderWithRename();
    await fireEvent.dblClick(container.querySelector(".cards")!);
    expect(onRenameColumn).not.toHaveBeenCalled();
  });
});

describe("Column in-place rename", () => {
  function renderRenaming(renameDraft: string | null = "Inbox") {
    const callbacks = {
      onRenameColumn: vi.fn(),
      onRenameDraftChange: vi.fn(),
      onCommitRename: vi.fn(),
      onCancelRename: vi.fn(),
    };
    const { container } = render(Column, {
      props: { column, cards: [], renameDraft, renameFocusRequest: 1, ...callbacks },
    });
    const input = container.querySelector<HTMLInputElement>("input.column-name-input");
    return { container, input, ...callbacks };
  }

  it("shows the name as text when not renaming", () => {
    const { container, input } = renderRenaming(null);
    expect(input).toBeNull();
    expect(container.querySelector(".column-name")?.textContent).toBe("Inbox");
  });

  it("opens a focused input with the whole name selected", () => {
    const { input } = renderRenaming();
    expect(input?.value).toBe("Inbox");
    expect(document.activeElement).toBe(input);
    expect(input?.selectionStart).toBe(0);
    expect(input?.selectionEnd).toBe("Inbox".length);
  });

  it("reports typed text as the draft", async () => {
    const { input, onRenameDraftChange } = renderRenaming();
    await fireEvent.input(input!, { target: { value: "Later" } });
    expect(onRenameDraftChange).toHaveBeenCalledWith("Later");
  });

  it("commits on Enter and cancels on Escape", async () => {
    const { input, onCommitRename, onCancelRename } = renderRenaming();
    await fireEvent.keyDown(input!, { key: "Enter" });
    expect(onCommitRename).toHaveBeenCalledOnce();
    await fireEvent.keyDown(input!, { key: "Escape" });
    expect(onCancelRename).toHaveBeenCalledOnce();
  });

  it("does not commit on the Enter that confirms an IME composition", async () => {
    const { input, onCommitRename } = renderRenaming();
    await fireEvent.keyDown(input!, { key: "Enter", isComposing: true });
    await fireEvent.keyDown(input!, { key: "Enter", keyCode: 229 });
    expect(onCommitRename).not.toHaveBeenCalled();
  });

  it("keeps the input open without committing when it loses focus", async () => {
    const { container, input, onCommitRename, onCancelRename } = renderRenaming();
    await fireEvent.blur(input!);
    expect(container.querySelector("input.column-name-input")).toBe(input);
    expect(onCommitRename).not.toHaveBeenCalled();
    expect(onCancelRename).not.toHaveBeenCalled();
  });

  it("does not restart the rename on double-clicks inside the input", async () => {
    const { input, onRenameColumn } = renderRenaming();
    await fireEvent.dblClick(input!);
    expect(onRenameColumn).not.toHaveBeenCalled();
  });
});

describe("Column description in the header", () => {
  const described = { ...column, description: "Raw ideas to sort later" };

  function renderDescribed(props: Record<string, unknown> = {}) {
    const { container } = render(Column, {
      props: { column: described, cards: [], ...props },
    });
    return {
      header: container.querySelector<HTMLElement>(".column-header")!,
      description: container.querySelector<HTMLElement>(".column-description"),
    };
  }

  it("shows nothing for a column without a description", () => {
    const { container } = render(Column, { props: { column, cards: [] } });
    expect(container.querySelector(".column-description")).toBeNull();
  });

  it("shows the description as one line with the full text as its title", () => {
    const { description } = renderDescribed();
    expect(description?.textContent).toBe("Raw ideas to sort later");
    expect(description?.title).toBe("Raw ideas to sort later");
    expect(description?.classList.contains("expanded")).toBe(false);
  });

  it("expands the description and marks the header strongly in column focus", () => {
    const { header, description } = renderDescribed({ focused: true, focusMode: "column" });
    expect(description?.classList.contains("expanded")).toBe(true);
    expect(header.classList.contains("focused")).toBe(true);
    expect(header.classList.contains("current")).toBe(false);
  });

  it("keeps one line and marks the header weakly in card focus", () => {
    const { header, description } = renderDescribed({ focused: true, focusMode: "card" });
    expect(description?.classList.contains("expanded")).toBe(false);
    expect(header.classList.contains("focused")).toBe(false);
    expect(header.classList.contains("current")).toBe(true);
  });

  it("does not mark the header of another column", () => {
    const { header } = renderDescribed({ focused: false, focusMode: "column" });
    expect(header.classList.contains("focused")).toBe(false);
    expect(header.classList.contains("current")).toBe(false);
  });
});

describe("Column in-place description edit", () => {
  function renderEditing(renameField: "name" | "description" = "name") {
    const callbacks = {
      onDescriptionDraftChange: vi.fn(),
      onRenameFieldChange: vi.fn(),
      onCommitRename: vi.fn(),
      onCancelRename: vi.fn(),
    };
    const { container } = render(Column, {
      props: {
        column,
        cards: [],
        renameDraft: "Inbox",
        descriptionDraft: "Raw ideas",
        renameField,
        renameFocusRequest: 1,
        ...callbacks,
      },
    });
    return {
      nameInput: container.querySelector<HTMLInputElement>("input.column-name-input")!,
      descriptionInput: container.querySelector<HTMLInputElement>(
        "input.column-description-input",
      )!,
      ...callbacks,
    };
  }

  it("limits the description to 140 code points, not UTF-16 units", async () => {
    const { descriptionInput, onDescriptionDraftChange } = renderEditing();
    expect(descriptionInput.value).toBe("Raw ideas");

    await fireEvent.input(descriptionInput, { target: { value: "😀".repeat(140) } });
    expect(onDescriptionDraftChange).toHaveBeenLastCalledWith("😀".repeat(140));

    await fireEvent.input(descriptionInput, { target: { value: "😀".repeat(141) } });
    expect(descriptionInput.value).toBe("😀".repeat(140));
    expect(onDescriptionDraftChange).toHaveBeenLastCalledWith("😀".repeat(140));
  });

  it("lets a longer stored description be shortened without cutting more", async () => {
    const onDescriptionDraftChange = vi.fn();
    const legacy = "a".repeat(200);
    const { container } = render(Column, {
      props: {
        column,
        cards: [],
        renameDraft: "Inbox",
        descriptionDraft: legacy,
        renameField: "description",
        renameFocusRequest: 1,
        onDescriptionDraftChange,
      },
    });
    const input = container.querySelector<HTMLInputElement>("input.column-description-input")!;
    input.value = "a".repeat(199);
    input.setSelectionRange(100, 100);
    await fireEvent.input(input);
    expect(input.value).toBe("a".repeat(199));
    expect(onDescriptionDraftChange).toHaveBeenLastCalledWith("a".repeat(199));

    // Typing into it is still blocked, since the value stays over the limit.
    input.value = `${"a".repeat(100)}b${"a".repeat(99)}`;
    input.setSelectionRange(101, 101);
    await fireEvent.input(input);
    expect(input.value).toBe("a".repeat(199));
  });

  it("drops the excess just typed before the caret, keeping the text after it", async () => {
    const { descriptionInput, onDescriptionDraftChange } = renderEditing();
    descriptionInput.value = `${"a".repeat(70)}XY${"b".repeat(70)}`;
    descriptionInput.setSelectionRange(72, 72);
    await fireEvent.input(descriptionInput);
    expect(onDescriptionDraftChange).toHaveBeenLastCalledWith(`${"a".repeat(70)}${"b".repeat(70)}`);
    expect(descriptionInput.selectionStart).toBe(70);
  });

  it("opens with the description focused and selected when requested", () => {
    const { descriptionInput } = renderEditing("description");
    expect(document.activeElement).toBe(descriptionInput);
    expect(descriptionInput.selectionStart).toBe(0);
    expect(descriptionInput.selectionEnd).toBe("Raw ideas".length);
  });

  it("moves between the two inputs with Tab and Shift+Tab", async () => {
    const { nameInput, descriptionInput, onRenameFieldChange } = renderEditing();
    expect(document.activeElement).toBe(nameInput);
    await fireEvent.keyDown(nameInput, { key: "Tab" });
    expect(document.activeElement).toBe(descriptionInput);
    expect(onRenameFieldChange).toHaveBeenLastCalledWith("description");
    await fireEvent.keyDown(descriptionInput, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(nameInput);
    expect(onRenameFieldChange).toHaveBeenLastCalledWith("name");
  });

  it("reports typed text and commits or cancels from the description input", async () => {
    const { descriptionInput, onDescriptionDraftChange, onCommitRename, onCancelRename } =
      renderEditing("description");
    await fireEvent.input(descriptionInput, { target: { value: "Someday" } });
    expect(onDescriptionDraftChange).toHaveBeenCalledWith("Someday");
    await fireEvent.keyDown(descriptionInput, { key: "Enter" });
    expect(onCommitRename).toHaveBeenCalledOnce();
    await fireEvent.keyDown(descriptionInput, { key: "Escape" });
    expect(onCancelRename).toHaveBeenCalledOnce();
  });
});
