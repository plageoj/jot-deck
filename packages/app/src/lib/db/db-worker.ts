/** Worker entry: owns the browser database and answers the UI's requests. */

import { createRequestHandler } from "./db-host";
import type { DatabaseRequest } from "./db-protocol";
import { openMemoryDatabase } from "./sqlite-open";

const handle = createRequestHandler(openMemoryDatabase);

globalThis.addEventListener("message", async (event: MessageEvent<DatabaseRequest>) => {
  globalThis.postMessage(await handle(event.data));
});
