interface ExternalChangeApplierOptions {
  /** False while the user is in the middle of something a reload would disturb. */
  isFree: () => boolean;
  /** Load what others changed. Asks `mayApply` right before showing it, and
   * drops it when that is no longer true. Resolves to false when it could not
   * be loaded. */
  apply: (mayApply: () => boolean) => Promise<boolean>;
}

/**
 * Applies the changes made outside this window, one reload at a time. Changes
 * that arrive during a reload are covered by a single further one, and those
 * that arrive while the user is busy wait until `update` is called again. So
 * does a failed reload, rather than failing over and over.
 */
export class ExternalChangeApplier {
  private latest = 0;
  private applied = 0;
  private isRunning = false;

  constructor(private readonly options: ExternalChangeApplierOptions) {}

  /** To be called when a change is observed (`tick` grows with each) and when
   * the user may have become free. */
  async update(tick: number): Promise<void> {
    this.latest = tick;
    if (this.isRunning) return;
    this.isRunning = true;
    try {
      while (this.applied !== this.latest && this.options.isFree()) {
        const target = this.latest;
        let isDropped = false;
        const isLoaded = await this.options.apply(() => {
          isDropped ||= !this.options.isFree();
          return !isDropped;
        });
        if (isDropped) continue;
        if (isLoaded) this.applied = target;
        else if (this.latest === target) return;
      }
    } finally {
      this.isRunning = false;
    }
  }
}
