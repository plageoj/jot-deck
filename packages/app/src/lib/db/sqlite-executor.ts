import type { Database } from "@sqlite.org/sqlite-wasm";
import {
  OPERATIONS,
  isShownInOtherTabs,
  serializeError,
  type DatabaseOutcome,
  type OperationName,
} from "./db-protocol";
import { SqliteOperations } from "./sqlite-operations";
import { migrateSchema } from "./sqlite-schema";

/** Identifies a write across the times it is sent. `number` grows with every
 * new write of the client. */
export interface WriteKey {
  clientId: string;
  number: number;
}

/** The outcome of a write could not be looked up or recorded. Nothing was
 * stored, but a copy of it may still succeed, so it has not failed yet. */
export class UnsettledWriteError extends Error {}

function settle<T>(step: () => T): T {
  try {
    return step();
  } catch (error) {
    throw new UnsettledWriteError(serializeError(error).message);
  }
}

/**
 * Runs operations against an opened database, whatever storage it was opened
 * on. Each write is a single transaction, including the reads it depends on,
 * so a failure part-way leaves nothing behind.
 */
export class SqliteExecutor {
  private readonly operations: SqliteOperations;
  private lastRevision: number;

  constructor(private readonly db: Database) {
    migrateSchema(db);
    this.operations = new SqliteOperations(db);
    this.lastRevision = db.selectValue("SELECT revision FROM change_counter") as number;
  }

  /** Grows by one with every `executeOnce` that changed what tabs show. */
  get revision(): number {
    return this.lastRevision;
  }

  execute(operation: OperationName, args: unknown[]): unknown {
    const run = this.prepare(operation, args);
    return OPERATIONS[operation] === "write" ? this.db.transaction("IMMEDIATE", run) : run();
  }

  /**
   * Run a write unless it ran before, in which case its recorded outcome is
   * returned. Null means the client already has the answer and has moved on:
   * this is a late copy of the message, to be dropped. Throws only
   * `UnsettledWriteError`.
   */
  executeOnce(key: WriteKey, operation: OperationName, args: unknown[]): DatabaseOutcome | null {
    const applied = settle(
      () =>
        this.db.selectArray(
          "SELECT write_number, outcome FROM applied_writes WHERE client_id = ?",
          [key.clientId],
        ) as [number, string] | undefined,
    );
    if (applied && key.number < applied[0]) return null;
    if (applied?.[0] === key.number) return JSON.parse(applied[1]) as DatabaseOutcome;

    try {
      const run = this.prepare(operation, args);
      const [outcome, revision] = this.db.transaction("IMMEDIATE", () => {
        const changesBefore = this.db.changes(true);
        const outcome: DatabaseOutcome = { ok: true, value: run() };
        const hasChanged = this.db.changes(true) !== changesBefore;
        // In the write's own transaction: either all are stored or none.
        const revision =
          hasChanged && isShownInOtherTabs(operation, args)
            ? this.countChange()
            : this.lastRevision;
        this.record(key, outcome);
        return [outcome, revision] as const;
      });
      this.lastRevision = revision;
      return outcome;
    } catch (error) {
      const outcome: DatabaseOutcome = { ok: false, error: serializeError(error) };
      // The write was rolled back, so running it again would be safe for the
      // data. It is recorded anyway because a second run could succeed after
      // the user was told that it failed.
      settle(() => this.record(key, outcome));
      return outcome;
    }
  }

  /** Drop what `executeOnce` recorded for clients that cannot send again. */
  forgetClientsExcept(clientIds: string[]): void {
    this.db.exec({
      sql: "DELETE FROM applied_writes WHERE client_id NOT IN (SELECT value FROM json_each(?))",
      bind: [JSON.stringify(clientIds)],
    });
  }

  private countChange(): number {
    return this.db.selectValue(
      "UPDATE change_counter SET revision = revision + 1 RETURNING revision",
    ) as number;
  }

  private record(key: WriteKey, outcome: DatabaseOutcome): void {
    this.db.exec({
      sql: `INSERT INTO applied_writes (client_id, write_number, outcome) VALUES (?, ?, ?)
            ON CONFLICT(client_id) DO UPDATE
            SET write_number = excluded.write_number, outcome = excluded.outcome`,
      bind: [key.clientId, key.number, JSON.stringify(outcome)],
    });
  }

  private prepare(operation: OperationName, args: unknown[]): () => unknown {
    // The name comes from a message, so do not trust its type.
    if (!Object.hasOwn(OPERATIONS, operation)) {
      throw new Error(`Unknown database operation: ${operation}`);
    }
    return () =>
      (this.operations[operation] as (...args: unknown[]) => unknown).apply(this.operations, args);
  }
}
