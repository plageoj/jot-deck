import { isTauri } from "#lib/db/index.ts";

interface ReporterStreamEvent {
  kind: "begin" | "delta" | "end";
  card_id: string;
  column_id?: string;
  chunk?: string;
}

/** A reload waits for a pause in the changes, but not longer than the maximum. */
const DEBOUNCE_MS = 250;
const MAX_DELAY_MS = 1_000;

interface ExternalChangeEventsOptions {
  /** Subscribe to the changes the database backend itself reports, if it does. */
  watchBackend?: (listener: () => void) => (() => void) | undefined;
  onExternalChange: () => void;
  onReporterStream: (event: ReporterStreamEvent) => void;
}

/** Owns the subscriptions to changes made outside this window (other processes
 * on the desktop, other tabs in the browser) and coalesces their signals. */
export class ExternalChangeEvents {
  private unlisten: Array<() => void> = [];
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the changes waiting for `reloadTimer` began to arrive. */
  private burstStart = 0;
  private startGeneration = 0;
  private starting = false;

  constructor(private readonly options: ExternalChangeEventsOptions) {}

  async start(): Promise<void> {
    if (this.starting || this.unlisten.length > 0) return;
    if (!isTauri()) {
      const unwatch = this.options.watchBackend?.(() => this.requestExternalChange());
      if (unwatch) this.unlisten = [unwatch];
      return;
    }
    this.starting = true;
    const generation = this.startGeneration;

    try {
      const { listen } = await import("@tauri-apps/api/event");
      if (generation !== this.startGeneration) return;

      const externalChange = await listen("external-db-change", () =>
        this.requestExternalChange(),
      );
      if (generation !== this.startGeneration) {
        externalChange();
        return;
      }
      this.unlisten = this.unlisten.concat(externalChange);

      const reporterChange = await listen("reporter-change", () =>
        this.requestExternalChange(),
      );
      if (generation !== this.startGeneration) {
        reporterChange();
        return;
      }
      this.unlisten = this.unlisten.concat(reporterChange);

      const reporterStream = await listen<ReporterStreamEvent>(
        "reporter-stream",
        ({ payload }) => this.options.onReporterStream(payload),
      );
      if (generation !== this.startGeneration) {
        reporterStream();
        return;
      }
      this.unlisten = this.unlisten.concat(reporterStream);

      // Reconcile once after subscribing in case a commit landed between the
      // initial load and listener registration.
      this.options.onExternalChange();
    } catch (error) {
      if (generation === this.startGeneration) {
        this.clearListeners();
        throw error;
      }
    } finally {
      if (generation === this.startGeneration) this.starting = false;
    }
  }

  stop(): void {
    this.startGeneration++;
    this.starting = false;
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    this.clearListeners();
  }

  private clearListeners(): void {
    for (const unlisten of this.unlisten) unlisten();
    this.unlisten = [];
  }

  requestExternalChange(): void {
    const now = Date.now();
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    else this.burstStart = now;
    const remaining = Math.max(0, this.burstStart + MAX_DELAY_MS - now);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = null;
      this.options.onExternalChange();
    }, Math.min(DEBOUNCE_MS, remaining));
  }
}
