import { createRequestHandler } from "../db-host";
import { deserializeError } from "../db-protocol";
import { openMemoryDatabase } from "../sqlite-open";
import type { EditLockHolders } from "../edit-lock-holders";
import type { DatabaseBackend } from "../types";
import { createWebBackend } from "../web-backend";

/** The web backend with its database in this process instead of a Worker.
 * Messages are still cloned, so anything a Worker could not receive fails. */
export function createInProcessBackend(holders?: EditLockHolders): DatabaseBackend {
  const handle = createRequestHandler(openMemoryDatabase);
  let nextId = 0;
  return createWebBackend(async (command) => {
    const request = structuredClone({ ...command, id: String(nextId++) });
    const response = structuredClone(await handle(request));
    if (!response.ok) throw deserializeError(response.error);
    return response.value;
  }, holders);
}
