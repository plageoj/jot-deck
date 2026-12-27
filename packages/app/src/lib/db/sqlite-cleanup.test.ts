import type { Database } from "@sqlite.org/sqlite-wasm";
import { beforeEach, expect, it } from "vitest";
import type { Card, Column, Deck } from "../types";
import { deleteExpired } from "./sqlite-cleanup";
import { SqliteExecutor } from "./sqlite-executor";
import { openMemoryDatabase } from "./sqlite-open";

const DAY_MS = 86_400_000;
let db: Database;
let executor: SqliteExecutor;
let columns: Column[];

const inDays = (days: number) => new Date(Date.now() + days * DAY_MS);
const names = (sql: string) => db.selectValues(sql);
const addCard = (column: Column, content: string) =>
  executor.execute("createCard", [{ column_id: column.id, content }]) as Card;

beforeEach(async () => {
  db = await openMemoryDatabase();
  executor = new SqliteExecutor(db);
  const deck = executor.execute("createDeck", [{ name: "Deck" }]) as Deck;
  columns = ["A", "B"].map(
    (name) => executor.execute("createColumn", [{ deck_id: deck.id, name }]) as Column,
  );
});

it("deletes trashed cards after 30 days, with tags nothing else uses", () => {
  const card = addCard(columns[0], "old #gone #shared");
  addCard(columns[0], "kept #shared");
  executor.execute("deleteCard", [card.id]);

  deleteExpired(db, inDays(29));
  expect(names("SELECT content FROM cards")).toHaveLength(2);
  deleteExpired(db, inDays(31));
  expect(names("SELECT content FROM cards")).toEqual(["kept #shared"]);
  expect(names("SELECT name FROM tags")).toEqual(["shared"]);
});

it("makes a live card in an expired column restorable, and deletes the rest", () => {
  // Older versions could put a card into a deleted column.
  const card = addCard(columns[0], "alive");
  addCard(columns[0], "deleted with the column");
  executor.execute("deleteCard", [addCard(columns[0], "deleted before").id]);
  for (const column of columns) executor.execute("deleteColumn", [column.id]);
  db.exec({ sql: "UPDATE cards SET deleted_at = NULL WHERE id = ?", bind: [card.id] });
  deleteExpired(db, inDays(31));
  expect(names("SELECT name FROM columns")).toEqual(["A"]);
  // Not extended again by the next run.
  deleteExpired(db, inDays(60));
  expect(names("SELECT name FROM columns")).toEqual(["A"]);

  executor.execute("restoreColumn", [columns[0].id]);
  expect(names("SELECT content FROM cards WHERE deleted_at IS NULL ORDER BY content")).toEqual([
    "alive",
    "deleted with the column",
  ]);
});

it("lets a rescued card expire like any other", () => {
  const card = addCard(columns[0], "alive");
  executor.execute("deleteColumn", [columns[0].id]);
  db.exec({ sql: "UPDATE cards SET deleted_at = NULL WHERE id = ?", bind: [card.id] });
  deleteExpired(db, inDays(31));
  deleteExpired(db, inDays(62));
  expect(names("SELECT content FROM cards")).toEqual([]);
});

it("deletes a trashed column together with its cards", () => {
  addCard(columns[0], "goes with it");
  addCard(columns[1], "stays");
  executor.execute("deleteColumn", [columns[0].id]);
  deleteExpired(db, inDays(31));
  expect(names("SELECT name FROM columns")).toEqual(["B"]);
  expect(names("SELECT content FROM cards")).toEqual(["stays"]);
});
