/** Worker entry: owns the browser database and answers the UI's requests. */

import { createRequestHandler } from "./db-host";
import type { DatabaseRequest } from "./db-protocol";
import { openMemoryDatabase } from "./sqlite-open";

const handle = createRequestHandler(openMemoryDatabase);

globalThis.addEventListener("message", async (event: MessageEvent<DatabaseRequest>) => {
  // Only the page that started this Worker can reach it, and browsers leave
  // `origin` empty for that. Refuse anything that claims to be from elsewhere.
  if (event.origin && event.origin !== globalThis.location.origin) return;
  globalThis.postMessage(await handle(event.data));
});
