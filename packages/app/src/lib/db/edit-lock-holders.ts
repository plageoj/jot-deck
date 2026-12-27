/**
 * Tells whose edit locks were left behind by a closed tab.
 *
 * An edit lock is stored in the database and outlives its tab, so a card being
 * edited on a reload would stay locked until the lease runs out. Every tab
 * therefore holds a Web Lock with its id, which the browser releases when the
 * tab is gone, and only then: a tab that hangs or is frozen keeps it. The id is
 * part of the name each edit lock is held under.
 */

const TAB_LOCK_PREFIX = "jot-deck:tab:";
const HOLDER = /^gui:tab-([^:]+):/;

export interface EditLockHolders {
  /** A name for an edit lock of this tab, different each time. */
  create(): string;
  /** Whether the tab that made the name is gone. False if that is not certain,
   * as with names made in another way. */
  isGone(holder: string): Promise<boolean>;
}

/** Resolves once other tabs can tell that this one is alive. */
export async function registerEditLockHolders(locks: LockManager): Promise<EditLockHolders> {
  const tabId = crypto.randomUUID();
  await new Promise<void>((held, failed) => {
    locks
      .request(TAB_LOCK_PREFIX + tabId, () => {
        held();
        return new Promise<never>(() => {});
      })
      .catch(failed);
  });
  return {
    create: () => `gui:tab-${tabId}:${crypto.randomUUID()}`,
    async isGone(holder) {
      const id = HOLDER.exec(holder)?.[1];
      if (!id) return false;
      const { held } = await locks.query();
      // An answer without this tab says nothing about the others.
      const isHeld = (id: string) => held?.some(({ name }) => name === TAB_LOCK_PREFIX + id);
      return !!isHeld(tabId) && !isHeld(id);
    },
  };
}
