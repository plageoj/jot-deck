import { describe, expect, it } from "vitest";
import {
  authorName,
  changeTarget,
  changeVerb,
  confirmationText,
  diffLines,
  groupChanges,
  recordedDiff,
  refusalText,
  restoreDiff,
  type DiffLine,
} from "./activity";
import { makeChange } from "./__fixtures__/models";

const labels: Record<string, string> = {
  "card-1": "First line\nsecond line",
  "card-2": "Neighbor",
  "col-1": "Inbox",
};
const label = (id: string) => labels[id] ?? null;

/** Compact form: " same", "-removed", "+added". */
const compact = (lines: DiffLine[]) =>
  lines.map((l) => ({ same: " ", removed: "-", added: "+" })[l.type] + l.text);

describe("groupChanges", () => {
  const at = (minute: number, id: string, author = "conn-1") =>
    makeChange(id, {
      op: "patch_card",
      author: { source: "mcp", id: author, label: null },
      created_at: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
    });
  const ids = (changes: ReturnType<typeof at>[]) =>
    groupChanges(changes).map((g) => g.changes.map((c) => c.id));

  it("keeps one author's changes together until a pause of more than five minutes", () => {
    expect(ids([at(20, "d"), at(15, "c"), at(9, "b"), at(8, "a")])).toEqual([
      ["d", "c"],
      ["b", "a"],
    ]);
  });

  it("splits when another author wrote in between", () => {
    expect(ids([at(3, "c"), at(2, "b", "conn-2"), at(1, "a")])).toEqual([["c"], ["b"], ["a"]]);
  });

  it("returns nothing for an empty history", () => {
    expect(groupChanges([])).toEqual([]);
  });
});

describe("naming", () => {
  it("names authors by client or registered Reporter name", () => {
    expect(authorName({ source: "mcp", id: "x", label: "Claude Code" }, {})).toBe("Claude Code");
    expect(authorName({ source: "mcp", id: "x", label: null }, {})).toBe("MCP client");
    expect(authorName({ source: "reporter", id: "r", label: null }, { r: "Mic" })).toBe("Mic");
    expect(authorName({ source: "reporter", id: "r", label: null }, {})).toBe("Reporter");
  });

  it("tells a rename from other column updates", () => {
    const attrs = { name: "A", description: null, private: false };
    const update = (after: object) =>
      changeVerb(
        makeChange("x", { op: "update_column", before: attrs, after: { ...attrs, ...after } }),
      );
    expect(update({ name: "B" })).toBe("Renamed column");
    expect(update({ private: true })).toBe("Edited column");
  });

  it("names the target by its current text, else by what was recorded", () => {
    const change = (target_id: string, content?: string) =>
      makeChange("x", {
        op: "patch_card",
        target_id,
        after: content === undefined ? null : { content },
      });
    expect(changeTarget(change("card-1", "old"), label)).toBe("First line");
    expect(changeTarget(change("gone", "\nold\ntext"), label)).toBe("old");
    expect(changeTarget(change("gone", " "), label)).toBe("(empty)");
    expect(changeTarget(change("gone"), label)).toBe("(no longer exists)");
  });
});

describe("change diffs", () => {
  it("shows an addition with its column", () => {
    const change = makeChange("x", {
      op: "append_card",
      after: { column_id: "col-1", content: "a\nb" },
    });
    expect(compact(recordedDiff(change, label))).toEqual(["+Column: Inbox", "+a", "+b"]);
  });

  it("shows a deletion with the text from the trash", () => {
    const change = makeChange("x", {
      op: "delete_card",
      before: { deleted: false },
      after: { deleted: true },
    });
    expect(compact(recordedDiff(change, label))).toEqual(["-First line", "-second line"]);
    expect(compact(recordedDiff({ ...change, target_id: "gone" }, label))).toEqual([
      "-(no longer exists)",
    ]);
  });

  it("shows moves by neighbor", () => {
    const card = makeChange("x", {
      op: "move_card",
      before: { column_id: "col-1", after_card_id: null },
      after: { column_id: "col-1", after_card_id: "card-2" },
    });
    expect(compact(recordedDiff(card, label))).toEqual([
      " Column: Inbox",
      "-At the top",
      "+Below: Neighbor",
    ]);
    const column = makeChange("x", {
      op: "move_column",
      before: { after_column_id: null },
      after: { after_column_id: "col-1" },
    });
    expect(compact(recordedDiff(column, label))).toEqual(["-First column", "+After: Inbox"]);
  });

  it("limits a column restore to the attributes that would be written", () => {
    const change = makeChange("x", {
      op: "update_column",
      before: { name: "A", description: null, private: false },
      after: { name: "A", description: "d", private: true },
    });
    expect(compact(recordedDiff(change, label))).toEqual([
      " Name: A",
      "-Description: (none)",
      "-Private: no",
      "+Description: d",
      "+Private: yes",
    ]);
    expect(compact(restoreDiff(change, { description: "mine", private: true }, label))).toEqual([
      "-Description: mine",
      "-Private: yes",
      "+Description: (none)",
      "+Private: no",
    ]);
  });

  it("warns about the cards that go with a created column", () => {
    const attrs = { name: "A", description: null, private: false };
    const change = makeChange("x", { op: "create_column", after: attrs });
    expect(compact(restoreDiff(change, { ...attrs, card_count: 2 }, label))).toContain("-Cards: 2");
  });
});

describe("restores that would let agents read again", () => {
  const move = makeChange("x", {
    op: "move_card",
    target_kind: "card",
    before: { column_id: "col-1", after_card_id: null },
    after: { column_id: "col-2", after_card_id: null },
  });
  const update = makeChange("y", {
    op: "update_column",
    target_kind: "column",
    before: { name: "A", description: null, private: false },
    after: { name: "A", description: null, private: true },
  });

  it("shows what would become readable next to the change", () => {
    const current = { column_id: "col-2", after_card_id: null, exposes: true, content: "a\nb" };
    expect(compact(restoreDiff(move, current, label))).toEqual([
      "-Column: (no longer exists)",
      "+Column: Inbox",
      " At the top",
      " a",
      " b",
    ]);
    expect(compact(restoreDiff(update, { private: true, exposes: true, card_count: 3 }, label)))
      .toEqual(["-Private: yes", "+Private: no", " Cards: 3"]);
  });

  it("says so in the question and in a group's list", () => {
    expect(confirmationText(move, { exposes: true })).toContain(
      "agents (MCP clients and Reporters) will be able to read it again",
    );
    expect(confirmationText(update, { exposes: true, card_count: 1 })).toContain(
      "agents (MCP clients and Reporters) will be able to read it and its 1 card again",
    );
    expect(refusalText({ status: "changed", current: { exposes: true } })).toBe(
      "agents could read it again",
    );
  });
});

describe("diffLines", () => {
  const diff = (a: string, b: string) => compact(diffLines([...a], [...b])).join("");

  it.each([
    ["", "", ""],
    ["abc", "abc", " a b c"],
    ["abc", "axc", " a-b+x c"],
    ["abcd", "bd", "-a b-c d"],
    ["bd", "abcd", "+a b+c d"],
    ["aXbYc", "aYbXc", " a-X-b Y+b+X c"],
  ])("%j → %j", (a, b, expected) => {
    const result = diff(a, b);
    expect(result).toBe(expected);
  });

  it("replaces the middle as a whole when it is too large to compare", () => {
    const lines = (prefix: string) => Array.from({ length: 1100 }, (_, i) => `${prefix}${i}`);
    const result = diffLines(["top", ...lines("a"), "x"], ["top", ...lines("b"), "x"]);
    expect(result).toHaveLength(2 + 2200);
    expect(result[0]).toEqual({ type: "same", text: "top" });
    expect(result[1100].type).toBe("removed");
    expect(result[1101].type).toBe("added");
  });
});

describe("refusalText", () => {
  it("explains every outcome but success", () => {
    expect(refusalText({ status: "restored", placed_at_end: false })).toBeNull();
    expect(refusalText({ status: "locked" })).toBe("being edited or streamed");
    expect(refusalText({ status: "changed", current: { content: "x" } })).toBe("changed since");
    const deleted = { deleted: true, deleted_at: "2026-01-01T00:00:00Z" };
    expect(refusalText({ status: "changed", current: deleted })).toBe("deleted again since");
    expect(confirmationText(makeChange("x", { op: "delete_card" }), deleted)).toContain(
      "deleted again on",
    );
  });
});
