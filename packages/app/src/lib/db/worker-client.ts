import { ulid } from "ulid";
import { deserializeError, type DatabaseCommand, type DatabaseResponse } from "./db-protocol";

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** Sends commands to the database Worker and matches its answers to them. */
export class WorkerClient {
  private readonly pending = new Map<string, PendingRequest>();
  private hasAnswered = false;
  private startError: Error | null = null;

  constructor(private readonly worker: Worker) {
    worker.addEventListener("message", (event: MessageEvent<DatabaseResponse>) =>
      this.onResponse(event.data),
    );
    worker.addEventListener("error", (event) => this.onWorkerError(event));
  }

  send(command: DatabaseCommand): Promise<unknown> {
    if (this.startError) return Promise.reject(this.startError);
    return new Promise((resolve, reject) => {
      const id = ulid();
      // Throws on arguments that cannot be cloned, before anything is pending.
      this.worker.postMessage({ ...command, id });
      this.pending.set(id, { resolve, reject });
    });
  }

  private onResponse(response: DatabaseResponse): void {
    this.hasAnswered = true;
    const request = this.pending.get(response.id);
    if (!request) return;
    this.pending.delete(response.id);
    if (response.ok) request.resolve(response.value);
    else request.reject(deserializeError(response.error));
  }

  /** A Worker whose script fails to load never answers, so fail its requests.
   * Once it has answered, it reports failures as responses instead. */
  private onWorkerError(event: ErrorEvent): void {
    if (this.hasAnswered) return;
    this.startError = new Error(
      `Failed to start the database worker: ${event.message || "script could not be loaded"}`,
    );
    for (const request of this.pending.values()) request.reject(this.startError);
    this.pending.clear();
  }
}
