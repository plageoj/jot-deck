/** Worker entry: owns the browser database and answers the UI's requests. */

import { createWorkerHandler } from "./db-host";
import type { WorkerInput } from "./db-protocol";

const handle = createWorkerHandler((message) => globalThis.postMessage(message));

globalThis.addEventListener("message", (event: MessageEvent<WorkerInput>) => {
  // Only the page that started this Worker can reach it, and browsers leave
  // `origin` empty for that. Refuse anything that claims to be from elsewhere.
  if (event.origin && event.origin !== globalThis.location.origin) return;
  handle(event.data);
});
