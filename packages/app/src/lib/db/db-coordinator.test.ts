import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Deck } from "../types";
import { createBrowser, type FakeTab } from "./__fixtures__/tabs";
import type { DatabaseSession } from "./db-coordinator";
import type { DatabaseOutcome } from "./db-protocol";

let browser: Awaited<ReturnType<typeof createBrowser>>;

beforeEach(async () => {
  browser = await createBrowser();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

const deckNames = () => browser.db.selectValues("SELECT name FROM decks ORDER BY rowid");
const recordedTabs = () => browser.db.selectValue("SELECT COUNT(*) FROM applied_writes");

async function openTab(options?: Parameters<typeof browser.openTab>[0]): Promise<FakeTab> {
  const tab = browser.openTab(options);
  expect(await tab.open()).toEqual({ ok: true });
  return tab;
}

/** Watches a call without waiting for it. */
function track(call: Promise<DatabaseOutcome>) {
  const tracked = { outcome: null as DatabaseOutcome | null };
  void call.then((outcome) => (tracked.outcome = outcome));
  return tracked;
}

describe("one database for all tabs", () => {
  it("opens the database in one tab and answers all of them from it", async () => {
    const tabs = [browser.openTab(), browser.openTab(), browser.openTab()];
    const outcomes = await Promise.all(
      tabs.map((tab, i) => tab.call("createDeck", { name: `Deck ${i}` })),
    );

    expect(outcomes.every(({ ok }) => ok)).toBe(true);
    expect(browser.opened).toBe(1);
    expect(deckNames()).toHaveLength(3);
    for (const tab of tabs) {
      expect(await tab.call("getAllDecks")).toMatchObject({ value: { length: 3 } });
      expect(tab.status).toEqual({ persistent: true, blocked: null, openFailure: null, outdated: null });
    }
  });

  it("creates the first deck once when tabs start together", async () => {
    const seed = { name: "Getting Started", columns: [{ name: "Welcome", cards: ["Hello"] }] };
    const tabs = Array.from({ length: 4 }, () => browser.openTab());
    const outcomes = await Promise.all(tabs.map((tab) => tab.call("ensureFirstDeck", seed)));

    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({ ok: true, value: { decks: [{ name: "Getting Started" }] } });
    }
    // Only one tab may greet a new user.
    const created = outcomes.filter((o) => o.ok && (o.value as { created: boolean }).created);
    expect(created).toHaveLength(1);
    expect(browser.db.selectValue("SELECT COUNT(*) FROM cards")).toBe(1);
  });

  it("keeps the order of a tab's requests", async () => {
    await openTab();
    const tab = await openTab();
    const calls = [
      tab.call("setSettings", "key", "1"),
      tab.call("getSettings", "key"),
      tab.call("setSettings", "key", "2"),
      tab.call("getSettings", "key"),
    ];
    expect((await Promise.all(calls)).map((outcome) => outcome.ok && outcome.value)).toEqual([
      undefined,
      "1",
      undefined,
      "2",
    ]);
  });

  it("passes the reason of a failure on, and continues", async () => {
    await openTab();
    const tab = await openTab();
    const failure = { ok: false, error: { message: "Deck not found: missing" } };
    expect(await tab.call("getDeck", "missing")).toMatchObject(failure);
    expect(await tab.call("updateDeck", "missing", "x")).toMatchObject(failure);
    expect(await tab.call("createDeck", { name: "Next" })).toMatchObject({ ok: true });
  });
});

describe("when the leading tab closes", () => {
  it("lets the next tab take over with everything unanswered", async () => {
    const leader = await openTab();
    const tab = await openTab();
    leader.channel.pause();
    const write = track(tab.call("createDeck", { name: "Waiting" }));
    await settle();
    expect(write.outcome).toBeNull();

    leader.close();
    await settle();
    expect(write.outcome).toMatchObject({ ok: true, value: { name: "Waiting" } });
    expect(browser.opened).toBe(2);
  });

  it("does not repeat a write that was applied but not answered", async () => {
    const leader = await openTab();
    const tab = await openTab();
    // Closed after the commit, before the answer is out.
    vi.spyOn(leader.channel, "postMessage").mockImplementation(() => leader.close());
    const outcome = await tab.call("createDeck", { name: "Once" });

    expect(leader.channel.postMessage).toHaveBeenCalled();
    expect(browser.opened).toBe(2);
    expect(deckNames()).toEqual(["Once"]);
    const id = browser.db.selectValue("SELECT id FROM decks");
    expect(outcome).toMatchObject({ ok: true, value: { id } });
  });

  it("returns the recorded failure of a write instead of running it again", async () => {
    const leader = await openTab();
    const tab = await openTab();
    vi.spyOn(leader.channel, "postMessage").mockImplementation(() => {
      browser.db.exec("INSERT INTO decks VALUES ('late', 'Late', 'created_desc', '', '')");
      leader.close();
    });
    expect(await tab.call("updateDeck", "late", "Renamed")).toMatchObject({
      ok: false,
      error: { message: "Deck not found: late" },
    });
    expect(deckNames()).toEqual(["Late"]);
  });

  it("survives losing one leader after another", async () => {
    const leaders = [await openTab(), await openTab(), await openTab()];
    const tab = await openTab();
    const names = Array.from({ length: 30 }, (_, i) => `Deck ${i}`);
    const answered: string[] = [];
    const writing = (async () => {
      for (const name of names) {
        const outcome = await tab.call("createDeck", { name });
        answered.push(((outcome as { value: Deck }).value).name);
      }
    })();
    for (const leader of leaders) {
      // Lose the answer of one write to each leader.
      const post = leader.channel.postMessage.bind(leader.channel);
      let answers = 0;
      vi.spyOn(leader.channel, "postMessage").mockImplementation((message) => {
        if (message.type === "response" && ++answers === 5) leader.close();
        else post(message);
      });
    }
    await writing;
    expect(browser.opened).toBe(4);
    expect(answered).toEqual(names);
    expect(deckNames()).toEqual(names);
  });

  it("keeps the records of living tabs only", async () => {
    const leader = await openTab();
    const closed = await openTab();
    const living = await openTab();
    await closed.call("createDeck", { name: "A" });
    await living.call("createDeck", { name: "B" });
    expect(recordedTabs()).toBe(2);
    closed.close();
    leader.close();
    await living.call("getAllDecks");
    expect(recordedTabs()).toBe(1);
  });
});

describe("handing the database to a visible tab", () => {
  it("moves it when the leading tab is hidden, without losing writes", async () => {
    const first = await openTab({ deckName: "First" });
    const second = await openTab({ deckName: "Second", visible: false });
    const bystander = await openTab({ visible: false });
    const writes = Array.from({ length: 5 }, (_, i) => second.call("createDeck", { name: `${i}` }));

    second.update({ visible: true });
    await settle();
    expect(browser.opened).toBe(1);
    first.update({ visible: false });
    await Promise.all(writes);
    await pass(100);

    expect(browser.opened).toBe(2);
    expect(browser.openSessions).toBe(1);
    expect(deckNames()).toEqual(["0", "1", "2", "3", "4"]);
    // The new leader is the visible tab: it still answers with the others hung.
    first.channel.pause();
    bystander.channel.pause();
    expect(await second.call("getAllDecks")).toMatchObject({ ok: true });
  });

  it("stays put while no other tab is visible", async () => {
    const first = await openTab();
    await openTab({ visible: false });
    first.update({ visible: false });
    await pass(2_000);
    expect(browser.opened).toBe(1);
  });

  it("goes to another tab when the recipient closes at that moment", async () => {
    const leader = await openTab({ visible: false });
    // First in line, so that it gets the lock without being meant to.
    const other = await openTab({ visible: false });
    const recipient = await openTab({ visible: false });
    const post = leader.channel.postMessage.bind(leader.channel);
    vi.spyOn(leader.channel, "postMessage").mockImplementation((message) => {
      post(message);
      if (message.type === "handoff") recipient.close();
    });
    recipient.update({ visible: true });
    await settle();
    expect(leader.channel.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "handoff" }),
    );
    const write = track(other.call("createDeck", { name: "Kept" }));
    await pass(1_500);
    expect(write.outcome).toMatchObject({ ok: true });
    leader.close();
    expect(await other.call("getAllDecks")).toMatchObject({ value: { length: 1 } });
  });
});

describe("a leading tab that hangs", () => {
  it("is reported with the name of its deck, until it is closed", async () => {
    const leader = await openTab({ deckName: "Old name" });
    leader.update({ deckName: "Work" });
    const tab = await openTab({ deckName: "Mine" });
    leader.channel.pause();
    const write = track(tab.call("createDeck", { name: "Kept" }));

    await pass(1_500);
    expect(tab.status.blocked).toBeNull();
    await pass(1_000);
    expect(tab.status.blocked).toEqual({ reason: "unresponsive", deckName: "Work" });
    await pass(60_000);
    expect(write.outcome).toBeNull();

    leader.close();
    await settle();
    expect(write.outcome).toMatchObject({ ok: true });
    expect(tab.status.blocked).toBeNull();
    expect(deckNames()).toEqual(["Kept"]);
  });

  it("applies the write once when it comes back to many copies of it", async () => {
    const leader = await openTab();
    const tab = await openTab();
    const post = vi.spyOn(tab.channel, "postMessage");
    leader.channel.pause();
    const write = track(tab.call("createDeck", { name: "Kept" }));
    await pass(60_000);
    const copies = post.mock.calls.length;
    expect(copies).toBeGreaterThan(5);
    // Sent ever more slowly, for the leader has to go through all of them.
    expect(copies).toBeLessThan(20);

    leader.channel.resume();
    await settle();
    expect(write.outcome).toMatchObject({ ok: true });
    expect(tab.status.blocked).toBeNull();
    expect(deckNames()).toEqual(["Kept"]);
    // A copy that turns up after later writes is not applied either.
    await tab.call("createDeck", { name: "Later" });
    tab.channel.postMessage(post.mock.calls.find(([m]) => m.type === "request")![0]);
    await settle();
    expect(deckNames()).toEqual(["Kept", "Later"]);
  });

  it("is reported without a name when none is known", async () => {
    const leader = await openTab();
    leader.channel.pause();
    const tab = browser.openTab();
    void tab.open();
    await pass(2_500);
    expect(tab.status.blocked).toEqual({ reason: "unresponsive", deckName: null });
  });

  it("is not reported while nothing waits for it", async () => {
    const leader = await openTab();
    const tab = await openTab();
    leader.channel.pause();
    await pass(10_000);
    expect(tab.status.blocked).toBeNull();
  });
});

describe("opening the database", () => {
  function slowOpening() {
    let finish!: () => void;
    const opened = new Promise<void>((resolve) => (finish = resolve));
    const openDatabase = async (): Promise<DatabaseSession> => {
      await opened;
      return browser.openDatabase();
    };
    return { openDatabase, finish };
  }

  it("may take long without other tabs calling it a hang", async () => {
    const { openDatabase, finish } = slowOpening();
    const leader = browser.openTab({ openDatabase });
    await settle();
    const tab = browser.openTab();
    const calls = [leader.open(), tab.open()];
    await pass(10_000);
    expect(tab.status.blocked).toBeNull();
    expect(leader.status.blocked).toBeNull();
    finish();
    expect(await Promise.all(calls)).toEqual([{ ok: true }, { ok: true }]);
  });

  it("goes on when the records of closed tabs cannot be cleared", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tab = browser.openTab({
      openDatabase: async () => ({
        ...(await browser.openDatabase()),
        forgetClientsExcept: () => {
          throw new Error("disk full");
        },
      }),
    });
    expect(await tab.open()).toEqual({ ok: true });
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("a tab that cannot open the database", () => {
  const RETRYING = { message: "no access", isRetrying: true };
  const GAVE_UP = { message: "no access", isRetrying: false };
  const failure = { ok: false, error: { name: "Error", message: "no access" } };
  let isBroken: boolean;
  const openDatabase = async () => {
    if (isBroken) throw new Error("no access");
    return browser.openDatabase();
  };

  beforeEach(() => {
    isBroken = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  /** A write whose leader closed after the commit, before the answer was out. */
  async function writeWithoutAnswer(leader: FakeTab, tab: FakeTab) {
    vi.spyOn(leader.channel, "postMessage").mockImplementation(() => leader.close());
    const write = track(tab.call("createDeck", { name: "Once" }));
    await settle();
    expect(deckNames()).toEqual(["Once"]);
    return write;
  }

  it("lets a healthy one answer for a write that may have been applied", async () => {
    const leader = await openTab();
    const tab = await openTab({ openDatabase });
    const healthy = await openTab();
    const write = await writeWithoutAnswer(leader, tab);
    const later = await tab.call("createDeck", { name: "Next" });

    const id = browser.db.selectValue("SELECT id FROM decks WHERE name = 'Once'");
    expect(write.outcome).toMatchObject({ ok: true, value: { id } });
    expect(later).toMatchObject({ ok: true });
    expect(deckNames()).toEqual(["Once", "Next"]);
    expect(tab.statuses.map(({ openFailure }) => openFailure)).toContainEqual(RETRYING);
    expect(tab.status.openFailure).toBeNull();
    expect(await healthy.call("getAllDecks")).toMatchObject({ value: { length: 2 } });
  });

  it("recovers on its own from a failure that passes", async () => {
    const leader = await openTab();
    const tab = await openTab({ openDatabase });
    const write = await writeWithoutAnswer(leader, tab);
    const waiting = track(tab.call("createDeck", { name: "Next" }));
    await pass(1_000);
    expect(tab.status.openFailure).toEqual(RETRYING);
    expect([write.outcome, waiting.outcome]).toEqual([null, null]);

    isBroken = false;
    await pass(1_000);
    expect(tab.status.openFailure).toBeNull();
    expect(write.outcome).toMatchObject({ ok: true });
    expect(waiting.outcome).toMatchObject({ ok: true });
    expect(deckNames()).toEqual(["Once", "Next"]);
  });

  it("gives up in the end, but never calls a write failed that may be applied", async () => {
    const leader = await openTab();
    const tab = await openTab({ openDatabase });
    const write = await writeWithoutAnswer(leader, tab);
    const unsent = track(tab.call("createDeck", { name: "Unsent" }));
    const read = track(tab.call("getAllDecks"));
    await pass(4_000);
    expect(tab.status.openFailure).toEqual(GAVE_UP);
    expect(tab.status.blocked).toBeNull();
    expect([unsent.outcome, read.outcome]).toEqual([failure, failure]);
    await pass(60_000);
    expect(write.outcome).toBeNull();

    // A tab opened later settles it, without repeating it.
    await openTab();
    await settle();
    expect(write.outcome).toMatchObject({ ok: true });
    expect(tab.status.openFailure).toBeNull();
    expect(deckNames()).toEqual(["Once"]);
    expect(await tab.call("createDeck", { name: "Next" })).toMatchObject({ ok: true });
  });

  it("reports why when no tab can, and tries again on request", async () => {
    const tabs = [browser.openTab({ openDatabase }), browser.openTab({ openDatabase })];
    const calls = tabs.map((tab) => track(tab.open()));
    await pass(5_000);
    for (const [i, tab] of tabs.entries()) {
      expect(calls[i].outcome).toEqual(failure);
      expect(tab.status.openFailure).toEqual(GAVE_UP);
    }
    expect(await tabs[0].call("getAllDecks")).toEqual(failure);
    isBroken = false;
    expect(await tabs[0].call("getAllDecks")).toEqual({ ok: true, value: [] });
    expect(tabs.map((tab) => tab.status.openFailure)).toEqual([null, null]);
  });

  it("is not handed the database again and again", async () => {
    const leader = await openTab();
    const tab = await openTab({ openDatabase });
    leader.update({ visible: false });
    await pass(10_000);
    expect(browser.opened).toBe(2);
    expect(tab.status.openFailure).toBeNull();
    expect(await tab.call("createDeck", { name: "Works" })).toMatchObject({ ok: true });
  });

  it("tells about one that hangs after taking over", async () => {
    const leader = await openTab();
    const tab = await openTab({ openDatabase });
    const hanging = await openTab({ deckName: "Work" });
    hanging.channel.pause();
    vi.spyOn(hanging.channel, "postMessage").mockImplementation(() => {});
    const write = await writeWithoutAnswer(leader, tab);
    await pass(5_000);
    expect(tab.status.blocked).toEqual({ reason: "unresponsive", deckName: "Work" });
    hanging.close();
    isBroken = false;
    await settle();
    expect(write.outcome).toMatchObject({ ok: true });
  });

  it("sends nothing before the browser grants the lock that protects its writes", async () => {
    await openTab();
    browser.locks.isRefusing = true;
    const tab = browser.openTab();
    const write = track(tab.call("createDeck", { name: "Kept" }));
    await pass(100);
    expect(tab.status.openFailure).toEqual({ message: "locks refused", isRetrying: true });
    expect(write.outcome).toBeNull();
    browser.locks.isRefusing = false;
    await pass(1_000);
    expect(write.outcome).toMatchObject({ ok: true });
    expect(deckNames()).toEqual(["Kept"]);
  });
});

describe("a write that the storage neither takes nor records", () => {
  const breakStorage = () =>
    browser.db.exec(
      `CREATE TRIGGER broken BEFORE INSERT ON applied_writes
       BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
    );
  const repairStorage = () => browser.db.exec("DROP TRIGGER broken");

  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("stays unanswered in the leading tab, which tells why and goes on by itself", async () => {
    const tab = await openTab();
    breakStorage();
    const write = track(tab.call("createDeck", { name: "Kept" }));
    const next = track(tab.call("createDeck", { name: "Next" }));
    await pass(1_000);
    expect(tab.status.openFailure).toBeNull();
    await pass(60_000);
    expect(tab.status.openFailure).toMatchObject({
      message: expect.stringContaining("disk full"),
      isRetrying: true,
    });
    expect([write.outcome, next.outcome]).toEqual([null, null]);

    repairStorage();
    await pass(10_000);
    expect(write.outcome).toMatchObject({ ok: true });
    expect(next.outcome).toMatchObject({ ok: true });
    expect(tab.status.openFailure).toBeNull();
    expect(deckNames()).toEqual(["Kept", "Next"]);
  });

  it("stays unanswered in another tab, which reports the leading one", async () => {
    await openTab({ deckName: "Work" });
    const tab = await openTab();
    breakStorage();
    const write = track(tab.call("createDeck", { name: "Kept" }));
    await pass(60_000);
    expect(write.outcome).toBeNull();
    expect(tab.status.blocked).toEqual({ reason: "unresponsive", deckName: "Work" });

    repairStorage();
    await pass(10_000);
    expect(write.outcome).toMatchObject({ ok: true });
    expect(tab.status.blocked).toBeNull();
    expect(deckNames()).toEqual(["Kept"]);
  });

  it("moves with the leading role", async () => {
    const first = await openTab();
    const second = await openTab({ visible: false });
    breakStorage();
    const write = track(first.call("createDeck", { name: "Kept" }));
    await pass(5_000);
    first.update({ visible: false });
    second.update({ visible: true });
    await pass(1_000);
    expect(browser.opened).toBe(2);
    expect(write.outcome).toBeNull();
    repairStorage();
    await pass(10_000);
    expect(write.outcome).toMatchObject({ ok: true });
    expect(deckNames()).toEqual(["Kept"]);
  });
});

describe("tabs that run different versions of the app", () => {
  it.each([
    ["newer", 1, 2],
    ["older", 2, 1],
  ])("does not hand over while a tab of a %s version is in line", async (_, own, foreign) => {
    const leader = await openTab({ version: own });
    const other = browser.openTab({ version: foreign, visible: false });
    const opened = track(other.open());
    await settle();
    const heir = await openTab({ version: own, visible: false });

    leader.update({ visible: false });
    heir.update({ visible: true });
    await pass(100);
    expect(browser.opened).toBe(1);
    expect(opened.outcome).toBeNull();
    expect(await heir.call("createDeck", { name: "Saved" })).toMatchObject({ ok: true });

    // Without it, the hand-off works again.
    other.close();
    heir.update({ visible: false });
    heir.update({ visible: true });
    await pass(100);
    expect(browser.opened).toBe(2);
    leader.channel.pause();
    expect(await heir.call("getAllDecks")).toMatchObject({ value: [{ name: "Saved" }] });
  });

  it("lets the older leader finish and asks for its reload", async () => {
    const older = await openTab({ deckName: "Work", version: 1 });
    const newer = browser.openTab({ version: 2 });
    const opened = track(newer.open());
    await settle();

    expect(newer.status.blocked).toEqual({ reason: "outdated", deckName: "Work" });
    expect(older.status.outdated).toBe("still-saving");
    expect(await older.call("createDeck", { name: "Last words" })).toMatchObject({ ok: true });
    await pass(5_000);
    expect(newer.status.blocked?.reason).toBe("outdated");
    expect(opened.outcome).toBeNull();

    // Even hidden, it keeps the database: its open editor could not save later.
    older.update({ visible: false });
    newer.update({ visible: false });
    newer.update({ visible: true });
    await settle();
    expect(browser.opened).toBe(1);

    older.close();
    await settle();
    expect(opened.outcome).toEqual({ ok: true });
    expect(newer.status).toMatchObject({ blocked: null, openFailure: null, outdated: null });
  });

  it("tells an older tab that it cannot save under a newer leader", async () => {
    const leader = await openTab({ version: 2 });
    const older = browser.openTab({ version: 1 });
    const write = track(older.call("createDeck", { name: "Not answered" }));
    await pass(5_000);
    expect(older.status).toMatchObject({ blocked: null, openFailure: null, outdated: "cut-off" });
    expect(leader.status.outdated).toBeNull();
    expect(write.outcome).toBeNull();
    expect(deckNames()).toEqual([]);

    leader.close();
    await settle();
    expect(write.outcome).toMatchObject({ ok: true });
    expect(older.status.outdated).toBe("still-saving");
  });
});

describe("telling tabs about changes by others", () => {
  const rename = (tab: FakeTab, name: string) => tab.call("updateDeck", "deck", name);
  let leader: FakeTab;
  let tab: FakeTab;
  let other: FakeTab;
  const changes = () => [leader, tab, other].map((each) => each.changes);

  beforeEach(async () => {
    leader = await openTab();
    browser.db.exec("INSERT INTO decks VALUES ('deck', 'Deck', 'created_desc', '', '')");
    tab = await openTab();
    other = await openTab();
  });

  it("tells every tab but the one that wrote", async () => {
    expect(changes()).toEqual([0, 0, 0]);
    await rename(tab, "A");
    await settle();
    expect(changes()).toEqual([1, 0, 1]);
    await rename(leader, "B");
    await settle();
    expect(changes()).toEqual([1, 1, 2]);
  });

  it("tells of a write only once it is settled", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    browser.db.exec(
      `CREATE TRIGGER broken BEFORE INSERT ON applied_writes
       BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
    );
    void tab.call("createDeck", { name: "Late" });
    await pass(5_000);
    expect(changes()).toEqual([0, 0, 0]);
    browser.db.exec("DROP TRIGGER broken");
    await pass(10_000);
    expect(changes()).toEqual([1, 0, 1]);
  });

  it("stays quiet about writes that change nothing on screen", async () => {
    const card = "card";
    browser.db.exec(`
      INSERT INTO columns (id, deck_id, name, position, created_at, updated_at)
        VALUES ('column', 'deck', 'Column', 0, '', '');
      INSERT INTO cards (id, column_id, content, position, created_at, updated_at)
        VALUES ('${card}', 'column', '', 0, '', '');
    `);
    await tab.call("acquireCardLock", card, "gui:tab");
    await tab.call("releaseCardLock", card, "gui:tab");
    await tab.call("setSettings", "active_deck_id", '"deck"');
    await tab.call("ensureFirstDeck", { name: "Unused", columns: [] });
    await tab.call("updateDeck", "missing", "Fails");
    await settle();
    expect(changes()).toEqual([0, 0, 0]);
    await tab.call("mergeSettings", "app", [{ path: ["theme"], value: "dark" }]);
    await settle();
    expect(changes()).toEqual([1, 0, 1]);
  });

  it("does not call changes from before a tab opened new, nor a change of leader", async () => {
    await rename(tab, "A");
    const late = await openTab();
    leader.close();
    await late.call("getAllDecks");
    await pass(100);
    expect(browser.opened).toBe(2);
    expect([late.changes, tab.changes, other.changes]).toEqual([0, 0, 1]);
  });

  it("makes up for a message lost with the leader that committed", async () => {
    // Closed after the commit, before it told anybody.
    vi.spyOn(leader.channel, "postMessage").mockImplementation(() => leader.close());
    await rename(tab, "A");
    await settle();
    expect(other.changes).toBe(1);
  });

  /** Drops what the tab receives, as a browser may do while it is frozen. */
  function deafen(target: FakeTab) {
    const drop = (event: Event) => event.stopImmediatePropagation();
    const dispatch = vi.spyOn(target.channel, "dispatchEvent").mockImplementation((event) => {
      drop(event);
      return true;
    });
    return () => dispatch.mockRestore();
  }

  it("makes up for messages lost while a tab was frozen, once it resumes", async () => {
    const listen = deafen(other);
    await rename(tab, "A");
    await rename(tab, "B");
    listen();
    await pass(1_000);
    expect(other.changes).toBe(0);

    other.resume();
    await settle();
    expect(other.changes).toBe(1);
    other.resume();
    await settle();
    expect(changes()).toEqual([2, 0, 1]);
  });

  it("notices a lost message by the tab's own next write", async () => {
    const listen = deafen(other);
    await rename(tab, "A");
    listen();
    await rename(other, "B");
    expect(other.changes).toBe(1);
  });

  it("makes up for messages a leader could not send, once that resumes", async () => {
    vi.spyOn(leader.channel, "postMessage").mockImplementationOnce(() => {});
    await rename(leader, "A");
    await settle();
    expect(changes()).toEqual([0, 0, 0]);
    leader.resume();
    await settle();
    expect(changes()).toEqual([0, 1, 1]);
  });
});
