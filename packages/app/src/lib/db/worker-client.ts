import { ulid } from "ulid";
import {
  deserializeError,
  isWrite,
  type DatabaseCommand,
  type DatabaseResponse,
  type DatabaseStatus,
  type WorkerOutput,
} from "./db-protocol";

interface PendingRequest {
  isWrite: boolean;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

export interface WorkerClientEvents {
  onStatus?: (status: DatabaseStatus) => void;
  /** Another tab changed the data. */
  onChange?: () => void;
  /** Whether any write waits for its answer. Called when that changes. */
  onSavingChange?: (isSaving: boolean) => void;
}

/** Sends commands to the database Worker and matches its answers to them. */
export class WorkerClient {
  private readonly pending = new Map<string, PendingRequest>();
  private isSaving = false;
  private hasStarted = false;
  private startError: Error | null = null;

  constructor(
    private readonly worker: Worker,
    private readonly events: WorkerClientEvents = {},
  ) {
    worker.addEventListener("message", ({ data }: MessageEvent<WorkerOutput>) => {
      this.hasStarted = true;
      if ("id" in data) this.onResponse(data);
      else if (data.type === "changed") this.events.onChange?.();
      else this.events.onStatus?.(data.status);
    });
    worker.addEventListener("error", (event) => this.onWorkerError(event));
  }

  send(command: DatabaseCommand): Promise<unknown> {
    if (this.startError) return Promise.reject(this.startError);
    return new Promise((resolve, reject) => {
      const id = ulid();
      // Throws on arguments that cannot be cloned, before anything is pending.
      this.worker.postMessage({ ...command, id });
      this.pending.set(id, { isWrite: isWrite(command), resolve, reject });
      this.updateSaving();
    });
  }

  private onResponse(response: DatabaseResponse): void {
    const request = this.pending.get(response.id);
    if (!request) return;
    this.pending.delete(response.id);
    this.updateSaving();
    if (response.ok) request.resolve(response.value);
    else request.reject(deserializeError(response.error));
  }

  private updateSaving(): void {
    const isSaving = [...this.pending.values()].some((request) => request.isWrite);
    if (isSaving === this.isSaving) return;
    this.isSaving = isSaving;
    this.events.onSavingChange?.(isSaving);
  }

  /** A Worker whose script fails to load never answers, so fail its requests.
   * Once it has sent anything, it reports failures as responses instead. */
  private onWorkerError(event: ErrorEvent): void {
    if (this.hasStarted) return;
    this.startError = new Error(
      `Failed to start the database worker: ${event.message || "script could not be loaded"}`,
    );
    for (const request of this.pending.values()) request.reject(this.startError);
    this.pending.clear();
    this.updateSaving();
  }
}
