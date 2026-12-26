import type { Database } from "@sqlite.org/sqlite-wasm";
import { beforeEach, describe, expect, it } from "vitest";
import type { OperationName } from "./db-protocol";
import { SqliteExecutor } from "./sqlite-executor";
import { openMemoryDatabase } from "./sqlite-open";
import type { Card, Column, Deck } from "../types";

let db: Database;
let executor: SqliteExecutor;

beforeEach(async () => {
  db = await openMemoryDatabase();
  executor = new SqliteExecutor(db);
});

function deckWithColumns(...names: string[]) {
  const deck = executor.execute("createDeck", [{ name: "Deck" }]) as Deck;
  const columns = names.map(
    (name) => executor.execute("createColumn", [{ deck_id: deck.id, name }]) as Column,
  );
  return { deck, columns };
}

/** Make the statement a write ends with fail, after its earlier ones ran. */
function failOn(event: string) {
  db.exec(`CREATE TRIGGER fail BEFORE ${event} BEGIN SELECT RAISE(ABORT, 'injected'); END`);
}

describe("SqliteExecutor transactions", () => {
  it("rolls a column move back when its last statement fails", () => {
    const { deck, columns } = deckWithColumns("A", "B", "C");
    const before = executor.execute("getColumnsByDeck", [deck.id]);
    failOn(`UPDATE ON columns WHEN OLD.id = '${columns[2].id}'`);

    expect(() => executor.execute("moveColumn", [columns[2].id, 0])).toThrow("injected");
    expect(executor.execute("getColumnsByDeck", [deck.id])).toEqual(before);
  });

  it("rolls a new card and the shifted cards back when tagging fails", () => {
    const { columns } = deckWithColumns("A");
    executor.execute("createCard", [{ column_id: columns[0].id, content: "first" }]);
    const before = executor.execute("getCardsByColumn", [columns[0].id]);
    failOn("INSERT ON card_tags");

    expect(() =>
      executor.execute("createCard", [
        { column_id: columns[0].id, content: "second #tag", position: 0 },
      ]),
    ).toThrow("injected");
    expect(executor.execute("getCardsByColumn", [columns[0].id])).toEqual(before);
    expect(db.selectValue("SELECT COUNT(*) FROM tags")).toBe(0);
  });

  it("leaves the source column alone when the target column does not exist", () => {
    const { columns } = deckWithColumns("A");
    const [first] = ["first", "second"].map(
      (content) =>
        executor.execute("createCard", [{ column_id: columns[0].id, content }]) as Card,
    );
    const before = executor.execute("getCardsByColumn", [columns[0].id]);

    expect(() => executor.execute("moveCardToColumn", [first.id, "missing"])).toThrow(
      "FOREIGN KEY constraint failed",
    );
    expect(executor.execute("getCardsByColumn", [columns[0].id])).toEqual(before);
  });

  it("accepts further writes after a failed one", () => {
    expect(() => executor.execute("getDeck", ["missing"])).toThrow("Deck not found: missing");
    expect(() => executor.execute("updateDeck", ["missing", "x"])).toThrow(
      "Deck not found: missing",
    );
    expect(executor.execute("createDeck", [{ name: "Next" }])).toMatchObject({ name: "Next" });
  });
});

it("keeps existing data when opened on a database that already has the schema", () => {
  const { deck } = deckWithColumns("A");
  const reopened = new SqliteExecutor(db);
  expect(reopened.execute("getAllDecks", [])).toEqual([deck]);
});

it.each(["constructor", "toString", "dropEverything"])("rejects the unknown operation %s", (name) => {
  expect(() => executor.execute(name as OperationName, [])).toThrow(
    `Unknown database operation: ${name}`,
  );
});
