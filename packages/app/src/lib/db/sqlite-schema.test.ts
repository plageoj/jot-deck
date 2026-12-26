import { expect, it } from "vitest";
import { openMemoryDatabase } from "./sqlite-open";
import { migrateSchema, SCHEMA_VERSION } from "./sqlite-schema";

const schemaOf = (db: Awaited<ReturnType<typeof openMemoryDatabase>>) =>
  db.selectArrays("SELECT name, sql FROM sqlite_schema ORDER BY name");

it("upgrades a database of an older version and keeps its data", async () => {
  const fresh = await openMemoryDatabase();
  migrateSchema(fresh);

  const old = await openMemoryDatabase();
  migrateSchema(old);
  old.exec(`
    DROP TABLE applied_writes;
    DROP TABLE change_counter;
    PRAGMA user_version = 1;
    INSERT INTO decks VALUES ('deck', 'Old', 'created_desc', '', '');
  `);
  migrateSchema(old);

  expect(old.selectValue("PRAGMA user_version")).toBe(SCHEMA_VERSION);
  expect(schemaOf(old)).toEqual(schemaOf(fresh));
  expect(old.selectValue("SELECT name FROM decks")).toBe("Old");
});

it("leaves a step that fails undone", async () => {
  const db = await openMemoryDatabase();
  db.exec("CREATE TABLE applied_writes (unexpected)");
  expect(() => migrateSchema(db)).toThrow("already exists");
  expect(db.selectValue("PRAGMA user_version")).toBe(1);
});

it("refuses a database of a newer version without touching it", async () => {
  const db = await openMemoryDatabase();
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  expect(() => migrateSchema(db)).toThrow("newer version of Jot Deck");
  expect(schemaOf(db)).toEqual([]);
});
