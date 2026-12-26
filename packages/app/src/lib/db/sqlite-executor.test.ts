import type { Database } from "@sqlite.org/sqlite-wasm";
import { beforeEach, describe, expect, it } from "vitest";
import type { OperationName } from "./db-protocol";
import { SqliteExecutor, UnsettledWriteError } from "./sqlite-executor";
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

describe("SqliteExecutor.executeOnce", () => {
  const key = (number: number) => ({ clientId: "tab", number });
  const createDeck = (number: number, name: string) =>
    executor.executeOnce(key(number), "createDeck", [{ name }]);
  const deckNames = () => db.selectValues("SELECT name FROM decks ORDER BY rowid");

  it("answers a repeated write with its recorded outcome", () => {
    const outcome = createDeck(1, "Once");
    expect(outcome).toMatchObject({ ok: true, value: { name: "Once" } });
    // Whoever has the database open by then.
    executor = new SqliteExecutor(db);
    expect(createDeck(1, "Once")).toEqual(outcome);
    expect(createDeck(2, "Next")).toMatchObject({ ok: true });
    expect(createDeck(1, "Once")).toBeNull();
    expect(deckNames()).toEqual(["Once", "Next"]);
  });

  it("numbers the writes of each client on their own", () => {
    createDeck(1, "A");
    executor.executeOnce({ clientId: "other", number: 1 }, "createDeck", [{ name: "B" }]);
    executor.forgetClientsExcept(["other"]);
    expect(deckNames()).toEqual(["A", "B"]);
    expect(db.selectValues("SELECT client_id FROM applied_writes")).toEqual(["other"]);
  });

  it("gives no outcome, and stores nothing, while it cannot record one", () => {
    failOn("INSERT ON applied_writes");
    expect(() => createDeck(1, "Lost")).toThrow(UnsettledWriteError);
    expect(() => createDeck(1, "Lost")).toThrow("injected");
    expect(deckNames()).toEqual([]);
    db.exec("DROP TRIGGER fail");
    expect(createDeck(1, "Again")).toMatchObject({ ok: true });
    expect(deckNames()).toEqual(["Again"]);
  });

  it("gives no outcome while it cannot tell whether the write ran before", () => {
    createDeck(1, "Once");
    db.exec("ALTER TABLE applied_writes RENAME TO unreadable");
    expect(() => createDeck(1, "Once")).toThrow(UnsettledWriteError);
    db.exec("ALTER TABLE unreadable RENAME TO applied_writes");
    expect(createDeck(1, "Once")).toMatchObject({ ok: true });
    expect(deckNames()).toEqual(["Once"]);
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
