import { describe, it, expect } from "vitest";
import { columnDescriptionLength, columnRenameToCommit, type ColumnRename } from "./columnRename";
import type { Column } from "./types";
import { makeColumn } from "./__fixtures__/models";

function namedColumn(id: string, deckId: string, name: string): Column {
  return { ...makeColumn(id, deckId), name };
}

function makeRename(draft: string, descriptionDraft = "Things to sort"): ColumnRename {
  return {
    deckId: "deck-a",
    columnId: "col-1",
    originalName: "Inbox",
    originalDescription: "Things to sort",
    draft,
    descriptionDraft,
    field: "name",
    focusRequest: 1,
  };
}

const deckAColumns = [namedColumn("col-1", "deck-a", "Inbox")];

describe("columnRenameToCommit", () => {
  it("returns the trimmed name draft", () => {
    expect(columnRenameToCommit(makeRename("  Later  "), "deck-a", deckAColumns)).toEqual({
      name: "Later",
    });
  });

  it.each(["", "   ", "Inbox", " Inbox "])("skips a blank or unchanged name draft (%j)", (draft) => {
    expect(columnRenameToCommit(makeRename(draft), "deck-a", deckAColumns)).toBeNull();
  });

  it("returns a changed description alone", () => {
    expect(columnRenameToCommit(makeRename("Inbox", " Raw input "), "deck-a", deckAColumns)).toEqual(
      { description: "Raw input" },
    );
  });

  it("returns an emptied description so it gets cleared", () => {
    expect(columnRenameToCommit(makeRename("Inbox", "  "), "deck-a", deckAColumns)).toEqual({
      description: "",
    });
  });

  it("returns both fields when both changed", () => {
    expect(columnRenameToCommit(makeRename("Later", "Someday"), "deck-a", deckAColumns)).toEqual({
      name: "Later",
      description: "Someday",
    });
  });

  it("folds line breaks in the description into spaces", () => {
    expect(
      columnRenameToCommit(makeRename("Inbox", "one\r\n two\nthree"), "deck-a", deckAColumns),
    ).toEqual({ description: "one two three" });
  });

  it("leaves an untouched stored description alone on a name-only edit", () => {
    const rename: ColumnRename = {
      ...makeRename("Later"),
      originalDescription: " one\ntwo ",
      descriptionDraft: " one\ntwo ",
    };
    expect(columnRenameToCommit(rename, "deck-a", deckAColumns)).toEqual({ name: "Later" });
  });

  it("skips a column no longer in the current deck", () => {
    expect(columnRenameToCommit(makeRename("Later"), "deck-a", [])).toBeNull();
  });

  it("still saves a draft from another deck after a deck switch", () => {
    const deckBColumns = [namedColumn("col-9", "deck-b", "Elsewhere")];
    expect(columnRenameToCommit(makeRename("Later"), "deck-b", deckBColumns)).toEqual({
      name: "Later",
    });
  });
});

describe("columnDescriptionLength", () => {
  it("counts code points, not UTF-16 units", () => {
    expect(columnDescriptionLength("あ😀")).toBe(2);
  });
});
