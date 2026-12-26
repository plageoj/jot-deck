import type { Database } from "@sqlite.org/sqlite-wasm";
import { OPERATIONS, type OperationName } from "./db-protocol";
import { SqliteOperations } from "./sqlite-operations";
import { createSchema } from "./sqlite-schema";

/**
 * Runs operations against an opened database, whatever storage it was opened
 * on. Each write is a single transaction, including the reads it depends on,
 * so a failure part-way leaves nothing behind.
 */
export class SqliteExecutor {
  private readonly operations: SqliteOperations;

  constructor(private readonly db: Database) {
    createSchema(db);
    this.operations = new SqliteOperations(db);
  }

  execute(operation: OperationName, args: unknown[]): unknown {
    // The name comes from a message, so do not trust its type.
    if (!Object.hasOwn(OPERATIONS, operation)) {
      throw new Error(`Unknown database operation: ${operation}`);
    }
    const run = () =>
      (this.operations[operation] as (...args: unknown[]) => unknown).apply(this.operations, args);
    return OPERATIONS[operation] === "write" ? this.db.transaction("IMMEDIATE", run) : run();
  }
}
