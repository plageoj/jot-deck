/**
 * Lets every tab use the one saved database.
 *
 * The Worker of each tab has a coordinator. The one holding the leader lock
 * opens the database and runs the requests of all tabs, one at a time; the
 * others relay theirs to it. The browser releases the lock when the leader's
 * tab closes, and the next tab in line takes over.
 *
 * What keeps writes from being lost or applied twice:
 * - A request stays in its tab's queue until it is answered. Whenever a new
 *   leader appears, everything unanswered is sent again.
 * - A tab sends a write only after its previous one was answered, and numbers
 *   them. The database records the last number and outcome of each tab, so a
 *   repeated write is recognised by any leader (`SqliteExecutor.executeOnce`).
 * - A record is dropped only when its tab is gone, which its client lock tells
 *   even about a tab that is frozen.
 * - A write is answered only once its outcome is recorded. Until then it stays
 *   in the queue and runs again.
 * - A write that was sent may have been applied, so only an answer settles it.
 *   A tab that cannot open the database keeps it for whoever can.
 *
 * How a tab learns about the changes of others, even if messages got lost:
 * - The database counts the changes, and every message about them carries that
 *   number. Any later message therefore makes up for the ones missed before.
 * - A new leader tells the number, which covers changes whose leader closed
 *   before telling. A tab in use again asks for it (`resume`).
 * - A tab's own change is skipped only if its number follows the last one known,
 *   so that a missed change right before it is noticed.
 */

import {
  isWrite,
  serializeError,
  type DatabaseCommand,
  type DatabaseOutcome,
  type DatabaseRequest,
  type DatabaseStatus,
  type OperationName,
  type TabState,
  type WorkerOutput,
} from "./db-protocol";
import { PROTOCOL_VERSION, type RelayEnvelope, type RelayMessage } from "./relay-protocol";
import { UnsettledWriteError, type WriteKey } from "./sqlite-executor";

const LEADER_LOCK = "jot-deck:leader";
/** Held by every tab as long as it lives, followed by its client id. That starts
 * with the version, so that tabs of any version can tell who is in line. */
const CLIENT_LOCK_PREFIX = "jot-deck:client:";
/** Held by every tab, followed by the name of its deck. The browser reports
 * the locks of a hung tab too, so this is how others learn its name. */
const DECK_LOCK_PREFIX = "jot-deck:deck:";
export const RELAY_CHANNEL = "jot-deck:relay";

const TICK_MS = 250;
/** Time without a sign of life from the leader before the user is told. Counted
 * in ticks because a sleeping computer or frozen tab does not tick. */
const STALL_TICKS = 8;
const RESEND_TICKS = 2;
/** A hung leader finds every copy in its inbox, so slow down once it stalls. */
const MAX_RESEND_TICKS = 32;
/** How long the other tabs let the recipient of a hand-off go first. */
const HANDOFF_MS = 1_000;
const YIELD_MS = 50;
/** Attempts to open the database before giving up, and the growing pause in
 * between, which stays below the time after which a leader counts as hung. */
const OPEN_ATTEMPTS = 4;
const RETRY_STEP_MS = 500;

/** The opened database, as the leader uses it. */
export interface DatabaseSession {
  execute(operation: OperationName, args: unknown[]): unknown;
  executeOnce(key: WriteKey, operation: OperationName, args: unknown[]): DatabaseOutcome | null;
  /** Number of the last change to the data. */
  revision(): number;
  forgetClientsExcept(clientIds: string[]): void;
  /** Release the files, so that another tab can open them. */
  close(): void;
}

export interface CoordinatorOptions {
  openDatabase: () => Promise<DatabaseSession>;
  locks: LockManager;
  channel: BroadcastChannel;
  post: (message: WorkerOutput) => void;
  tab: TabState;
  /** Overridden by tests only. */
  version?: number;
}

type Role =
  /** Not known to other tabs yet. */
  | "joining"
  /** In line for the leader lock; requests are relayed. */
  | "following"
  | "opening"
  | "leading"
  /** Out of line after repeatedly failing to open the database. */
  | "failed";

interface QueuedRequest {
  id: string;
  command: DatabaseCommand;
  /** Number of the write; null for a read, which may run any number of times. */
  write: number | null;
  sent: boolean;
}

export class DatabaseCoordinator {
  private readonly clientId: string;
  private readonly version: number;
  private role: Role = "joining";
  private session: DatabaseSession | null = null;
  private stepDown: (() => void) | null = null;
  private hasClientLock = false;

  /** Unanswered requests, oldest first. */
  private readonly queue: QueuedRequest[] = [];
  private lastWrite = 0;
  /** Why this tab, while leading, could not settle its oldest write. */
  private storageError = "";
  private ticker: ReturnType<typeof setInterval> | null = null;
  private silentTicks = 0;
  private resendAtTick = RESEND_TICKS;
  /** Grows with every sign of life from a leader. */
  private contacts = 0;

  /** The last change this tab knows of. Null until the first answer, before
   * which the UI has read nothing that could be out of date. */
  private revision: number | null = null;

  /** The tab a hand-off is meant for; everyone else lets it go first. */
  private heir: string | null = null;
  private heirTimer: ReturnType<typeof setTimeout> | undefined;

  private failedAttempts = 0;
  /** Whether the last attempt to open the database, if any, succeeded. */
  private canOpen = true;
  /** Settles when it is time to line up again after a failure. */
  private pause: Promise<void> | null = null;
  private endPause: (() => void) | null = null;

  private tab: TabState;
  private releaseDeckName: (() => void) | null = null;
  private status: DatabaseStatus = {
    persistent: true,
    blocked: null,
    openFailure: null,
    outdated: null,
  };

  constructor(private readonly options: CoordinatorOptions) {
    this.version = options.version ?? PROTOCOL_VERSION;
    this.clientId = `${this.version}:${crypto.randomUUID()}`;
    this.tab = options.tab;
    options.channel.addEventListener("message", (event: MessageEvent<RelayEnvelope>) =>
      this.onRelay(event.data),
    );
    options.post({ type: "status", status: this.status });
    this.publishDeckName();
    void this.join();
  }

  request({ id, ...command }: DatabaseRequest): void {
    const write = isWrite(command) ? ++this.lastWrite : null;
    this.queue.push({ id, command, write, sent: false });
    this.ticker ??= setInterval(() => this.tick(), TICK_MS);
    if (this.role === "failed") this.endPause?.();
    else this.flush();
  }

  updateTab(tab: TabState): void {
    const previous = this.tab;
    this.tab = tab;
    if (tab.deckName !== previous.deckName) this.publishDeckName();
    if (tab.visible === previous.visible) return;
    // A leader that got hidden asks for a visible tab to take over.
    if (this.role === "leading" && !tab.visible) this.announce();
    this.offerToLead();
  }

  /** The tab may have missed messages. A leader has not missed any itself, but
   * others may have, if this tab was frozen while leading. */
  resume(): void {
    if (this.role === "leading") this.tellRevision(null);
    else if (this.role === "following") this.send({ type: "sync", from: this.clientId });
  }

  // --- Leadership ---

  /** Relay requests to the leader until it is this tab's turn to lead, and
   * line up again after handing over or failing to open the database. */
  private async join(): Promise<never> {
    for (;;) {
      try {
        if (!this.hasClientLock) {
          // Before the first write is sent: from then on its record must be kept.
          await this.holdClientLock();
          this.hasClientLock = true;
          this.role = "following";
          this.canOpen = true;
          this.setStatus({ openFailure: null });
          this.flush();
        }
        const turn = this.options.locks.request(LEADER_LOCK, async () => {
          if (this.heir !== null && this.heir !== this.clientId) return false;
          // Not left to the outer handler: once the lock is free, another tab may
          // announce itself, which has to find this one done with failing.
          await this.lead().catch((error) => this.onOpenFailed(error));
          return true;
        });
        // Only now, because a leader hands over to nobody who is not in line.
        this.offerToLead();
        const hadTurn = await turn;
        if (!hadTurn) await new Promise((resolve) => setTimeout(resolve, YIELD_MS));
      } catch (error) {
        this.onOpenFailed(error);
      }
      await this.pause;
      this.pause = null;
    }
  }

  private holdClientLock(): Promise<void> {
    return new Promise((held, failed) => {
      this.options.locks
        .request(CLIENT_LOCK_PREFIX + this.clientId, () => {
          held();
          return new Promise<never>(() => {});
        })
        .catch(failed);
    });
  }

  /** Called with the leader lock held, which is released on return. */
  private async lead(): Promise<void> {
    this.role = "opening";
    this.setStatus({ blocked: null });
    const session = await this.options.openDatabase();
    try {
      const living = await this.livingClients();
      // An answer without this tab is not one to delete records by.
      if (living.includes(this.clientId)) session.forgetClientsExcept(living);
    } catch (error) {
      console.warn("[db] Failed to clear records of closed tabs:", error);
    }

    const steppedDown = new Promise<void>((resolve) => (this.stepDown = resolve));
    this.session = session;
    this.role = "leading";
    this.heir = null;
    this.canOpen = true;
    this.onOpened();
    this.learnRevision(session.revision(), null);
    this.announce();
    this.tellRevision(null);
    this.flush();

    await steppedDown;
    session.close();
  }

  private async handOver(to: string): Promise<void> {
    if (!(await this.canHandOver(to))) return;
    // The answer took time.
    if (this.role !== "leading" || this.tab.visible) return;
    // From here on nothing runs in this tab, so the database can be closed.
    this.role = "following";
    this.session = null;
    this.send({ type: "handoff", to });
    this.letFirst(to);
    this.stepDown?.();
  }

  /** Whether the lock will reach `to`. The browser gives it to whoever is next in
   * line, and only tabs of this version let the recipient go first. One of
   * another version would take the database and cut the tabs of this one off. */
  private async canHandOver(to: string): Promise<boolean> {
    try {
      const { held = [], pending = [] } = await this.options.locks.query();
      const ownPrefix = `${CLIENT_LOCK_PREFIX}${this.version}:`;
      const nameOf = new Map(
        held
          .filter(({ name }) => name?.startsWith(ownPrefix))
          .map(({ clientId, name }) => [clientId, name]),
      );
      const line = pending
        .filter(({ name }) => name === LEADER_LOCK)
        .map(({ clientId }) => nameOf.get(clientId));
      return line.includes(CLIENT_LOCK_PREFIX + to) && !line.includes(undefined);
    } catch (error) {
      console.warn("[db] Failed to look up the tabs in line:", error);
      return false;
    }
  }

  private letFirst(clientId: string): void {
    this.heir = clientId;
    clearTimeout(this.heirTimer);
    // The tab may have closed in the meantime.
    this.heirTimer = setTimeout(() => (this.heir = null), HANDOFF_MS);
  }

  /** Pause before the next attempt, or give up after too many. */
  private onOpenFailed(error: unknown): void {
    const { message } = serializeError(error);
    console.warn("[db] Failed to open the database:", error);
    this.session = null;
    this.canOpen = false;
    this.failedAttempts++;
    const isRetrying = this.failedAttempts < OPEN_ATTEMPTS;
    if (!isRetrying) this.role = "failed";
    else this.role = this.hasClientLock ? "following" : "joining";
    this.silentTicks = 0;
    this.resendAtTick = RESEND_TICKS;
    this.setStatus({ blocked: null, openFailure: { message, isRetrying } });

    this.pause = new Promise((resolve) => {
      this.endPause = resolve;
      if (isRetrying) setTimeout(resolve, this.failedAttempts * RETRY_STEP_MS);
    });
    if (!isRetrying) this.rejectUnsent({ ok: false, error: serializeError(error) });
  }

  /** Fail what can be repeated without harm. A write that was sent cannot. */
  private rejectUnsent(outcome: DatabaseOutcome): void {
    for (const request of this.queue.splice(0)) {
      if (request.sent && request.write !== null) this.queue.push(request);
      else this.options.post({ id: request.id, ...outcome });
    }
    if (this.queue.length === 0) this.stopTicking();
  }

  /** The database is open, here or in the tab that just said so. */
  private onOpened(): void {
    this.failedAttempts = 0;
    if (this.role === "failed") this.role = this.hasClientLock ? "following" : "joining";
    this.reconnect();
    this.setStatus({ openFailure: null });
    this.endPause?.();
  }

  private announce(): void {
    this.send({ type: "leader", from: this.clientId, visible: this.tab.visible });
  }

  /** Browsers freeze hidden tabs, so the database belongs in a visible one. The
   * leader ignores the offer while it is visible itself. A tab that failed to
   * open the database does not offer, or it would be handed over in vain. */
  private offerToLead(): void {
    if (this.role === "following" && this.tab.visible && this.canOpen) {
      this.send({ type: "want", from: this.clientId });
    }
  }

  private async livingClients(): Promise<string[]> {
    const { held = [] } = await this.options.locks.query();
    return held
      .map(({ name = "" }) => name)
      .filter((name) => name.startsWith(CLIENT_LOCK_PREFIX))
      .map((name) => name.slice(CLIENT_LOCK_PREFIX.length));
  }

  // --- Requests ---

  /** Run or send what can go now. A write holds back everything after it until
   * it is answered; that keeps the tab's requests in order. */
  private flush(): void {
    while (this.role === "leading" && this.queue.length > 0) {
      const { id, command, write } = this.queue[0];
      const outcome = this.run(this.clientId, command, write);
      // Not settled; `tick` tries again.
      if (!outcome) return;
      this.queue.shift();
      this.options.post({ id, ...outcome });
      if (this.status.openFailure) {
        this.reconnect();
        this.setStatus({ openFailure: null });
      }
    }
    // After a failure nobody is there to receive anything, and what has not been
    // sent can still be rejected.
    if (this.role === "following" && !this.status.openFailure) {
      for (const request of this.queue) {
        if (!request.sent) this.relay(request);
        if (request.write !== null) break;
      }
    }
    if (this.queue.length === 0) this.stopTicking();
  }

  /** Null when there is nothing to answer: a late copy, or a write that has to
   * run again because its outcome could not be recorded. */
  private run(
    clientId: string,
    command: DatabaseCommand,
    write: number | null,
  ): DatabaseOutcome | null {
    if (command.type === "open") return { ok: true };
    const { operation, args } = command;
    const session = this.session!;
    try {
      if (write === null) return { ok: true, value: session.execute(operation, args) };
      const outcome = session.executeOnce({ clientId, number: write }, operation, args);
      if (session.revision() !== this.revision) {
        this.learnRevision(session.revision(), clientId);
        this.tellRevision(clientId);
      }
      return outcome;
    } catch (error) {
      if (error instanceof UnsettledWriteError) {
        console.warn("[db]", error);
        this.storageError = error.message;
        return null;
      }
      return { ok: false, error: serializeError(error) };
    }
  }

  private relay(request: QueuedRequest): void {
    const { id, command, write } = request;
    request.sent = true;
    this.send({ type: "request", from: this.clientId, id, command, write });
  }

  private resend(): void {
    if (this.role !== "following") return;
    for (const request of this.queue) if (request.sent) this.relay(request);
  }

  // --- Changes to the data ---

  private learnRevision(revision: number, by: string | null): void {
    const known = this.revision;
    if (known !== null && revision <= known) return;
    this.revision = revision;
    const isOwn = by === this.clientId && revision === (known ?? 0) + 1;
    if (known !== null && !isOwn) this.options.post({ type: "changed" });
  }

  private tellRevision(by: string | null): void {
    if (this.revision !== null) this.send({ type: "changed", revision: this.revision, by });
  }

  // --- Messages from other tabs ---

  private send(message: RelayMessage): void {
    this.options.channel.postMessage({ ...message, version: this.version } satisfies RelayEnvelope);
  }

  private onRelay(message: RelayEnvelope): void {
    if (message.version !== this.version) {
      this.onOtherVersion(message);
      return;
    }
    if ("to" in message && message.to !== this.clientId && message.type !== "handoff") return;
    switch (message.type) {
      case "request":
        this.onRequest(message);
        break;
      case "response":
        this.onResponse(message);
        break;
      case "opening":
        this.reconnect();
        break;
      case "leader":
        this.heir = null;
        this.onOpened();
        this.resend();
        this.flush();
        if (!message.visible) this.offerToLead();
        break;
      case "want":
        if (this.role === "leading" && !this.tab.visible) void this.handOver(message.from);
        break;
      case "handoff":
        this.letFirst(message.to);
        break;
      case "changed":
        this.learnRevision(message.revision, message.by);
        break;
      case "sync":
        if (this.role === "leading") this.tellRevision(null);
        break;
    }
  }

  private onRequest(message: Extract<RelayMessage, { type: "request" }>): void {
    if (this.role === "opening") this.send({ type: "opening", to: message.from });
    if (this.role !== "leading") return;
    // A tab that has just opened starts to count from here.
    if (message.command.type === "open") this.tellRevision(null);
    const outcome = this.run(message.from, message.command, message.write);
    if (outcome) this.send({ type: "response", to: message.from, id: message.id, outcome });
  }

  private onResponse({ id, outcome }: Extract<RelayMessage, { type: "response" }>): void {
    this.reconnect();
    const index = this.queue.findIndex((request) => request.id === id);
    // The answer to an earlier copy already settled it.
    if (index === -1) return;
    this.queue.splice(index, 1);
    this.options.post({ id, ...outcome });
    this.flush();
  }

  private onOtherVersion(message: RelayEnvelope): void {
    const fromLeader =
      message.type === "leader" ||
      (message.type === "mismatch" && message.to === this.clientId);
    if (message.version > this.version) {
      if (fromLeader) this.setStatus({ outdated: "cut-off", blocked: null });
      else if (!this.status.outdated) this.setStatus({ outdated: "still-saving" });
    } else if (fromLeader && this.role === "following") {
      void this.reportBlocked("outdated");
    }
    if (message.type === "request" && this.role === "leading") {
      this.send({ type: "mismatch", to: message.from });
    }
  }

  // --- Requests that stay unanswered ---

  /** While leading, only a write that cannot be settled is left in the queue. */
  private tick(): void {
    const isLeading = this.role === "leading";
    if (!isLeading && this.role !== "following") return;
    this.silentTicks++;
    if (this.silentTicks === STALL_TICKS) {
      if (isLeading) {
        this.setStatus({ openFailure: { message: this.storageError, isRetrying: true } });
      } else {
        void this.reportBlocked("unresponsive");
      }
    }
    if (this.silentTicks >= this.resendAtTick) {
      this.resendAtTick +=
        this.silentTicks < STALL_TICKS
          ? RESEND_TICKS
          : Math.min(this.silentTicks, MAX_RESEND_TICKS);
      if (isLeading) this.flush();
      else this.resend();
    }
  }

  private stopTicking(): void {
    if (this.ticker !== null) clearInterval(this.ticker);
    this.ticker = null;
    this.silentTicks = 0;
    this.resendAtTick = RESEND_TICKS;
  }

  /** There is a leader this tab can work with. */
  private reconnect(): void {
    this.contacts++;
    this.silentTicks = 0;
    this.resendAtTick = RESEND_TICKS;
    const outdated = this.status.outdated && "still-saving";
    this.setStatus({ blocked: null, outdated });
  }

  private async reportBlocked(reason: "unresponsive" | "outdated"): Promise<void> {
    const { contacts } = this;
    const deckName = await this.leaderDeckName();
    const isStillBlocked =
      this.role === "following" &&
      this.contacts === contacts &&
      this.queue.length > 0 &&
      this.status.outdated !== "cut-off" &&
      (reason === "outdated" || !this.status.blocked);
    if (isStillBlocked) this.setStatus({ blocked: { reason, deckName } });
  }

  private async leaderDeckName(): Promise<string | null> {
    try {
      const { held = [] } = await this.options.locks.query();
      const leader = held.find(({ name }) => name === LEADER_LOCK);
      const deck = held.find(
        ({ name, clientId }) =>
          clientId === leader?.clientId && name?.startsWith(DECK_LOCK_PREFIX),
      );
      return deck?.name?.slice(DECK_LOCK_PREFIX.length) ?? null;
    } catch {
      return null;
    }
  }

  private publishDeckName(): void {
    this.releaseDeckName?.();
    this.releaseDeckName = null;
    if (this.tab.deckName === null) return;
    const held = new Promise<void>((resolve) => (this.releaseDeckName = resolve));
    // Shared, because several tabs may show decks of the same name.
    this.options.locks
      .request(DECK_LOCK_PREFIX + this.tab.deckName, { mode: "shared" }, () => held)
      .catch((error) => console.warn("[db] Failed to publish the deck name:", error));
  }

  private setStatus(change: Partial<DatabaseStatus>): void {
    const status = { ...this.status, ...change };
    if (JSON.stringify(status) === JSON.stringify(this.status)) return;
    this.status = status;
    this.options.post({ type: "status", status });
  }
}
