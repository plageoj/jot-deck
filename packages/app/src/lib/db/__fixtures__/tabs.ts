import { DatabaseCoordinator, type DatabaseSession } from "../db-coordinator";
import { startSession } from "../db-host";
import type {
  DatabaseOutcome,
  DatabaseStatus,
  OperationName,
  TabState,
  WorkerOutput,
} from "../db-protocol";
import type { RelayEnvelope } from "../relay-protocol";
import { openMemoryDatabase } from "../sqlite-open";

type Held = { name: string; mode: LockMode; clientId: string };
type Waiting = Held & { grant: () => void };

/** The browser's Web Locks, shared by tabs that can close at any time. */
class FakeLocks {
  /** While true, the browser refuses every request. */
  isRefusing = false;
  private held: Held[] = [];
  private waiting: Waiting[] = [];

  managerFor(clientId: string): LockManager {
    const request = (
      name: string,
      optionsOrCallback: LockOptions | (() => unknown),
      callback?: () => unknown,
    ) => {
      if (this.isRefusing) return Promise.reject(new Error("locks refused"));
      const run = (callback ?? optionsOrCallback) as () => unknown;
      const mode = (callback && (optionsOrCallback as LockOptions).mode) || "exclusive";
      return new Promise((resolve, reject) => {
        const lock = { name, mode, clientId };
        const grant = () => {
          this.held.push(lock);
          Promise.resolve()
            .then(run)
            .then(resolve, reject)
            .finally(() => {
              this.held = this.held.filter((other) => other !== lock);
              this.grantNext();
            });
        };
        this.waiting.push({ ...lock, grant });
        this.grantNext();
      });
    };
    const query = async () => ({
      held: this.held.map((lock) => ({ ...lock })),
      pending: this.waiting.map(({ grant: _, ...lock }) => lock),
    });
    return { request, query } as unknown as LockManager;
  }

  /** What the browser does with the locks of a tab that closes. */
  drop(clientId: string): void {
    this.held = this.held.filter((lock) => lock.clientId !== clientId);
    this.waiting = this.waiting.filter((lock) => lock.clientId !== clientId);
    this.grantNext();
  }

  private grantNext(): void {
    for (const lock of [...this.waiting]) {
      const isFree = this.held.every(
        ({ name, mode }) => name !== lock.name || (mode === "shared" && lock.mode === "shared"),
      );
      if (!isFree) continue;
      this.waiting.splice(this.waiting.indexOf(lock), 1);
      lock.grant();
    }
  }
}

/** A BroadcastChannel between fake tabs. Delivers in order, but not at once. */
class FakeChannel extends EventTarget {
  /** While set, incoming messages wait, like those of a hung tab. */
  private inbox: RelayEnvelope[] | null = null;

  constructor(private readonly peers: Set<FakeChannel>) {
    super();
    peers.add(this);
  }

  postMessage(message: RelayEnvelope): void {
    if (!this.peers.has(this)) return;
    const copy = structuredClone(message);
    for (const peer of this.peers) {
      if (peer !== this) queueMicrotask(() => peer.receive(copy));
    }
  }

  close(): void {
    this.peers.delete(this);
  }

  pause(): void {
    this.inbox ??= [];
  }

  resume(): void {
    const messages = this.inbox ?? [];
    this.inbox = null;
    for (const message of messages) this.receive(message);
  }

  private receive(message: RelayEnvelope): void {
    if (!this.peers.has(this)) return;
    if (this.inbox) this.inbox.push(message);
    else this.dispatchEvent(new MessageEvent("message", { data: message }));
  }
}

export interface FakeTab {
  readonly channel: FakeChannel;
  readonly statuses: DatabaseStatus[];
  readonly status: DatabaseStatus;
  /** How often the UI was told that others changed the data. */
  readonly changes: number;
  /** Settles when the coordinator answers; never after `close`. */
  call(operation: OperationName, ...args: unknown[]): Promise<DatabaseOutcome>;
  open(): Promise<DatabaseOutcome>;
  update(change: Partial<TabState>): void;
  resume(): void;
  close(): void;
}

export interface TabOptions extends Partial<TabState> {
  version?: number;
  openDatabase?: () => Promise<DatabaseSession>;
}

/** Tabs of one browser that share a real SQLite database. */
export async function createBrowser() {
  const db = await openMemoryDatabase();
  const locks = new FakeLocks();
  const channels = new Set<FakeChannel>();
  let nextId = 0;
  const browser = {
    db,
    locks,
    /** Sessions open right now, which must never be more than one. */
    openSessions: 0,
    /** How often the database was opened. */
    opened: 0,

    openDatabase: async (): Promise<DatabaseSession> => {
      if (++browser.openSessions > 1) throw new Error("The files are in use");
      browser.opened++;
      return startSession({ db, close: () => browser.openSessions-- });
    },

    openTab({ version, openDatabase, visible = true, deckName = null }: TabOptions = {}): FakeTab {
      const clientId = `tab-${nextId++}`;
      const channel = new FakeChannel(channels);
      const statuses: DatabaseStatus[] = [];
      const answers = new Map<string, (outcome: DatabaseOutcome) => void>();
      let tab: TabState = { visible, deckName };
      let isClosed = false;
      let changes = 0;
      let opensHere = false;

      const post = (message: WorkerOutput) => {
        if (isClosed) return;
        const output = structuredClone(message);
        if ("status" in output) {
          statuses.push(output.status);
        } else if ("type" in output) {
          changes++;
        } else {
          const { id, ...outcome } = output;
          answers.get(id)?.(outcome);
          answers.delete(id);
        }
      };
      const coordinator = new DatabaseCoordinator({
        openDatabase: async () => {
          const session = await (openDatabase ?? browser.openDatabase)();
          opensHere = true;
          return {
            ...session,
            close() {
              opensHere = false;
              session.close();
            },
          };
        },
        locks: locks.managerFor(clientId),
        channel: channel as unknown as BroadcastChannel,
        post,
        tab,
        version,
      });
      const request = (command: object) =>
        new Promise<DatabaseOutcome>((resolve) => {
          const id = `${clientId}/${nextId++}`;
          answers.set(id, resolve);
          coordinator.request(structuredClone({ ...command, id }) as never);
        });

      return {
        channel,
        statuses,
        get status() {
          return statuses.at(-1)!;
        },
        get changes() {
          return changes;
        },
        call: (operation, ...args) => request({ type: "call", operation, args }),
        open: () => request({ type: "open" }),
        update(change) {
          tab = { ...tab, ...change };
          coordinator.updateTab(tab);
        },
        resume: () => coordinator.resume(),
        close() {
          isClosed = true;
          channel.close();
          if (opensHere) browser.openSessions--;
          opensHere = false;
          locks.drop(clientId);
        },
      };
    },
  };
  return browser;
}
