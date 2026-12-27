import type { Card } from "#lib/types.ts";
import type { DatabaseBackend } from "#lib/db/index.ts";

const EDIT_LOCK_RENEWAL_MS = 30_000;

export interface EditSession {
  cardId: string;
  /** A fresh owner is required for every editor mount, even for the same card. */
  owner: string;
  expectedUpdatedAt: string;
}

type CardLockBackend = Pick<
  DatabaseBackend,
  | "acquireCardLock"
  | "updateCardContentCasOwned"
  | "updateCardContentCasAndRelease"
  | "releaseCardLock"
  | "discardEmptyCard"
  | "createLockHolder"
>;

interface CardEditSessionsOptions {
  getBackend: () => CardLockBackend;
  /** A lock operation returned a newer version of the card. */
  onCardChanged: (card: Card) => void;
  onRenewalError: (error: unknown) => void;
}

/**
 * Owns GUI card-edit sessions: lock acquisition, lease renewal, and owned
 * save/release. Persisted card state remains owned by DeckData, which is
 * told about every newer card version through `onCardChanged`. Failures
 * reject so the caller decides how to report them; only background lease
 * renewal reports through `onRenewalError`.
 */
export class CardEditSessions {
  private readonly sessions = new Map<string, EditSession>();
  private readonly leaseTimers = new Map<
    EditSession,
    ReturnType<typeof setInterval>
  >();
  /** A release waits for an already-started renewal before unlocking. */
  private readonly leaseRenewals = new Map<EditSession, Promise<void>>();
  private readonly releasing = new Set<EditSession>();
  private readonly saves = new Map<EditSession, Promise<unknown>>();
  /** The content each session started from or saved last. */
  private readonly storedContents = new WeakMap<EditSession, string>();

  constructor(private readonly options: CardEditSessionsOptions) {}

  /** Acquire the repository lock, or return the session already holding it. */
  async start(cardId: string): Promise<EditSession> {
    const existing = this.sessions.get(cardId);
    if (existing) return existing;
    const backend = this.options.getBackend();
    const owner = backend.createLockHolder?.() ?? `gui:${crypto.randomUUID()}`;
    const locked = await backend.acquireCardLock(cardId, owner);
    const session = { cardId, owner, expectedUpdatedAt: locked.updated_at };
    this.sessions.set(cardId, session);
    this.storedContents.set(session, locked.content);
    this.startLeaseRenewal(session);
    this.options.onCardChanged(locked);
    return session;
  }

  isActive(session: EditSession): boolean {
    return this.sessions.get(session.cardId) === session;
  }

  /** Settles, never rejecting, when the save under way does, retries included.
   * Whatever comes next has to wait for it: another save needs the version that
   * it leaves, and its retry would take back a lock released in the meantime. */
  pendingSave(session: EditSession): Promise<unknown> | undefined {
    return this.saves.get(session);
  }

  /** Commit content with the session's owner and version. `release` is
   * :wq/Ctrl+Enter; a failed save keeps the session so it can be retried. Not
   * to be called while another save is under way. */
  save(session: EditSession, content: string, release: boolean): Promise<Card> {
    const saving = this.runSave(session, content, release).finally(() =>
      this.saves.delete(session),
    );
    this.saves.set(session, saving.catch(() => {}));
    return saving;
  }

  private async runSave(session: EditSession, content: string, release: boolean): Promise<Card> {
    try {
      if (release) await this.prepareRelease(session);
      const updated = await this.write(session, content, release).catch(async (error) => {
        if (!(await this.catchUpWithMoves(session))) throw error;
        return this.write(session, content, release);
      });
      this.options.onCardChanged(updated);
      session.expectedUpdatedAt = updated.updated_at;
      this.storedContents.set(session, updated.content);
      if (release) this.complete(session);
      return updated;
    } catch (e) {
      if (release) this.abortRelease(session);
      throw e;
    }
  }

  private write(session: EditSession, content: string, release: boolean): Promise<Card> {
    const backend = this.options.getBackend();
    const { cardId, owner, expectedUpdatedAt } = session;
    return release
      ? backend.updateCardContentCasAndRelease(cardId, owner, content, expectedUpdatedAt)
      : backend.updateCardContentCasOwned(cardId, owner, content, expectedUpdatedAt);
  }

  /** The version of a card also changes when others move it or a card next to
   * it, which the edit lock allows. Take over the new version if that is all
   * that happened. Returns whether saving again can succeed. */
  private async catchUpWithMoves(session: EditSession): Promise<boolean> {
    try {
      const card = await this.options
        .getBackend()
        .acquireCardLock(session.cardId, session.owner);
      if (card.updated_at === session.expectedUpdatedAt) return false;
      if (card.content !== this.storedContents.get(session)) return false;
      session.expectedUpdatedAt = card.updated_at;
      return true;
    } catch {
      return false;
    }
  }

  /** End the session of a card that no longer exists, so there is nothing left
   * to unlock. */
  abandon(session: EditSession): void {
    if (this.isActive(session)) this.complete(session);
  }

  /** Release without saving. A no-op for a session that is no longer active;
   * a failed release keeps the session so the UI can retry with its owner. Not
   * to be called while a save is under way. */
  async release(session: EditSession): Promise<void> {
    if (!this.isActive(session)) return;
    try {
      await this.prepareRelease(session);
      const released = await this.options
        .getBackend()
        .releaseCardLock(session.cardId, session.owner);
      this.options.onCardChanged(released);
      this.complete(session);
    } catch (e) {
      this.abortRelease(session);
      throw e;
    }
  }

  /** Physically delete the still-empty card while releasing its session. Like
   * `release`, a failure keeps the session so the UI can retry. */
  async discard(session: EditSession): Promise<void> {
    if (!this.isActive(session)) return;
    try {
      await this.prepareRelease(session);
      await this.options
        .getBackend()
        .discardEmptyCard(session.cardId, session.owner, session.expectedUpdatedAt);
      this.complete(session);
    } catch (e) {
      this.abortRelease(session);
      throw e;
    }
  }

  private startLeaseRenewal(session: EditSession) {
    const timer = setInterval(() => {
      void this.renewLease(session);
    }, EDIT_LOCK_RENEWAL_MS);
    this.leaseTimers.set(session, timer);
  }

  private stopLeaseRenewal(session: EditSession) {
    const timer = this.leaseTimers.get(session);
    if (timer !== undefined) clearInterval(timer);
    this.leaseTimers.delete(session);
  }

  /** Prevent an in-flight renewal from reacquiring a lock after its release. */
  private async prepareRelease(session: EditSession) {
    this.releasing.add(session);
    this.stopLeaseRenewal(session);
    await this.leaseRenewals.get(session);
  }

  private complete(session: EditSession) {
    this.stopLeaseRenewal(session);
    this.releasing.delete(session);
    this.sessions.delete(session.cardId);
  }

  private abortRelease(session: EditSession) {
    this.releasing.delete(session);
    if (this.isActive(session) && !this.leaseTimers.has(session)) {
      this.startLeaseRenewal(session);
    }
  }

  private renewLease(session: EditSession) {
    if (!this.isActive(session) || this.releasing.has(session)) {
      this.stopLeaseRenewal(session);
      return Promise.resolve();
    }
    const renewal = this.options
      .getBackend()
      .acquireCardLock(session.cardId, session.owner)
      .then((locked) => {
        if (this.isActive(session) && !this.releasing.has(session)) {
          this.options.onCardChanged(locked);
        }
      })
      .catch((e) => {
        if (!this.releasing.has(session)) this.options.onRenewalError(e);
      })
      .finally(() => {
        if (this.leaseRenewals.get(session) === renewal) {
          this.leaseRenewals.delete(session);
        }
      });
    this.leaseRenewals.set(session, renewal);
    return renewal;
  }
}
