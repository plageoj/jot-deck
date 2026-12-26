import type { Database } from "@sqlite.org/sqlite-wasm";
import { serializeError, type DatabaseRequest, type DatabaseResponse } from "./db-protocol";
import { SqliteExecutor } from "./sqlite-executor";

/**
 * Answer requests against the database `openDatabase` returns, in the order
 * they arrive. The database is opened once, by the first request. The returned
 * function never rejects: a failure becomes an error response.
 */
export function createRequestHandler(
  openDatabase: () => Promise<Database>,
): (request: DatabaseRequest) => Promise<DatabaseResponse> {
  let opening: Promise<SqliteExecutor> | null = null;

  return async (request) => {
    try {
      opening ??= openDatabase().then((db) => new SqliteExecutor(db));
      const executor = await opening;
      const value =
        request.type === "call" ? executor.execute(request.operation, request.args) : undefined;
      return { id: request.id, ok: true, value };
    } catch (error) {
      return { id: request.id, ok: false, error: serializeError(error) };
    }
  };
}
