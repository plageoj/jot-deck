import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeckHistory, deckIdInPath } from "./deckHistory";
import { DeckSwitch } from "./deckSwitch";

/** jsdom has a history of its own, which goes back and forward asynchronously
 * like a browser. */
function traverse(go: () => void): Promise<void> {
  return new Promise((resolve) => {
    addEventListener("popstate", () => setTimeout(resolve), { once: true });
    go();
  });
}

const back = () => traverse(() => history.back());
const forward = () => traverse(() => history.forward());

describe("DeckHistory", () => {
  let decks: Set<string>;
  let current: string | null;
  const leaveDeck = vi.fn<() => Promise<boolean>>();
  const onMissingDeck = vi.fn();
  let deckHistory: DeckHistory;
  let deckSwitch: DeckSwitch;

  function show(deckId: string | null) {
    current = deckId;
    deckHistory.follow(deckId);
  }

  function create() {
    deckSwitch = new DeckSwitch(leaveDeck);
    return new DeckHistory({
      currentDeckId: () => current,
      hasDeck: (id) => decks.has(id),
      openDeck: show,
      chooseDeck: () => deckSwitch.choose(),
      onMissingDeck,
    });
  }

  beforeEach(() => {
    decks = new Set(["a", "b", "c"]);
    current = null;
    leaveDeck.mockReset().mockResolvedValue(true);
    onMissingDeck.mockReset();
    // An entry of an earlier test would be one to go back to.
    history.pushState(null, "", "/");
    deckHistory = create();
    deckHistory.start();
  });

  afterEach(() => deckHistory.stop());

  it("reads the deck from a path", () => {
    expect(deckIdInPath("/d/a")).toBe("a");
    expect(deckIdInPath("/d/a/")).toBe("a");
    for (const path of ["/", "/d", "/d/", "/d/a/b", "/x/a"]) {
      expect(deckIdInPath(path)).toBeNull();
    }
  });

  it("replaces the URL at first and adds an entry per switch", () => {
    const { length } = history;
    deckHistory.follow(null);
    expect(location.pathname).toBe("/");
    show("a");
    expect(location.pathname).toBe("/d/a");
    expect(history).toHaveLength(length);
    show("b");
    expect(location.pathname).toBe("/d/b");
    expect(history).toHaveLength(length + 1);
    show("b");
    expect(history).toHaveLength(length + 1);
  });

  it("keeps the query and the state of the router", () => {
    history.replaceState({ router: 1 }, "", "/?db=memory");
    show("a");
    show("b");
    expect(location.pathname + location.search).toBe("/d/b?db=memory");
    expect(history.state).toMatchObject({ router: 1 });
  });

  it("goes back and forward", async () => {
    show("a");
    show("b");
    await back();
    expect(current).toBe("a");
    await forward();
    expect(current).toBe("b");
    expect(location.pathname).toBe("/d/b");
  });

  it("replaces the URL of a deleted deck", () => {
    show("a");
    show("b");
    const { length } = history;
    decks.delete("b");
    show("c");
    expect(location.pathname).toBe("/d/c");
    expect(history).toHaveLength(length);
    expect(onMissingDeck).not.toHaveBeenCalled();
    decks.clear();
    show(null);
    expect(location.pathname).toBe("/");
  });

  it("stays when an entry is for a deck that is gone, without ending the edit", async () => {
    show("a");
    show("b");
    decks.delete("a");
    await back();
    expect(current).toBe("b");
    expect(location.pathname).toBe("/d/b");
    expect(onMissingDeck).toHaveBeenCalledOnce();
    expect(leaveDeck).not.toHaveBeenCalled();
  });

  it("gives an entry without a deck to the one on screen, silently", async () => {
    show("a");
    history.pushState(null, "", "/");
    show("b");
    history.replaceState(null, "", "/");
    show("c");
    history.pushState(null, "", "/d/c");
    await back();
    expect(location.pathname).toBe("/d/c");
    expect(onMissingDeck).not.toHaveBeenCalled();
  });

  it("returns to the entry of the deck on screen if leaving fails", async () => {
    for (const deck of ["a", "b", "c"]) show(deck);
    for (const leave of [async () => false, () => Promise.reject(new Error("failed"))]) {
      leaveDeck.mockImplementationOnce(leave);
      const returned = new Promise<void>((resolve) => {
        let events = 0;
        const count = () => {
          if (++events < 2) return;
          removeEventListener("popstate", count);
          resolve();
        };
        addEventListener("popstate", count);
      });
      history.go(-2);
      await returned;
      expect(current).toBe("c");
      expect(location.pathname).toBe("/d/c");
    }
    // The entries are all still there.
    await back();
    expect(current).toBe("b");
    await back();
    expect(current).toBe("a");
  });

  it("forgets a return that a deck opened just then has cut off", async () => {
    show("a");
    show("b");
    leaveDeck.mockResolvedValueOnce(false);
    const go = vi.spyOn(history, "go").mockImplementationOnce(() => show("c"));
    await back();
    await vi.waitFor(() => expect(current).toBe("c"));
    expect(go).toHaveBeenCalledOnce();
    expect(location.pathname).toBe("/d/c");
    await back();
    expect(current).toBe("a");
    expect(location.pathname).toBe("/d/a");
  });

  it("does not try again if the way back ends elsewhere", async () => {
    show("a");
    show("b");
    show("c");
    leaveDeck.mockImplementationOnce(async () => {
      // As if the user pressed the button once more just then.
      history.go(-1);
      return false;
    });
    vi.spyOn(history, "go").mockImplementationOnce(History.prototype.go);
    await back();
    await vi.waitFor(() => expect(location.pathname).toBe("/d/c"));
    expect(current).toBe("c");
    expect(leaveDeck).toHaveBeenCalledOnce();
  });

  it("replaces the URL if it cannot tell where the deck's entry is", async () => {
    show("a");
    history.replaceState(null, "", "/d/b");
    history.pushState(null, "", "/d/a");
    leaveDeck.mockResolvedValue(false);
    await back();
    expect(location.pathname).toBe("/d/a");
    expect(current).toBe("a");
  });

  it("opens only the last of several entries passed while saving", async () => {
    for (const deck of ["a", "b", "c"]) show(deck);
    let finish = (_hasLeft: boolean) => {};
    leaveDeck.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await back();
    await back();
    expect(current).toBe("c");
    finish(true);
    await vi.waitFor(() => expect(current).toBe("a"));
    expect(leaveDeck).toHaveBeenCalledOnce();
  });

  it("adds a deck chosen while saving after the entry reached by then", async () => {
    for (const deck of ["a", "b", "c"]) show(deck);
    let finish = (_hasLeft: boolean) => {};
    leaveDeck.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await traverse(() => history.go(-2));
    decks.add("d");
    deckSwitch.choose();
    show("d");
    finish(false);
    await new Promise((resolve) => setTimeout(resolve));
    expect(location.pathname).toBe("/d/d");
    expect(history.state.jotDeckIndex).toBe(1);
    await back();
    expect(current).toBe("a");
  });

  it("takes back the URL if a deck chosen while saving is not opened", async () => {
    show("a");
    show("b");
    let finish = (_hasLeft: boolean) => {};
    leaveDeck.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await back();
    const choice = deckSwitch.choose();
    finish(false);
    expect(await choice.mayOpen()).toBe(false);
    expect(location.pathname).toBe("/d/a");
    await traverse(() => deckHistory.restore());
    expect(location.pathname).toBe("/d/b");
    expect(current).toBe("b");
    deckHistory.restore();
    expect(location.pathname).toBe("/d/b");
  });

  it("opens nothing if the user came back while saving", async () => {
    show("a");
    show("b");
    let finish = (_hasLeft: boolean) => {};
    leaveDeck.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await back();
    await forward();
    finish(false);
    await new Promise((resolve) => setTimeout(resolve));
    expect(current).toBe("b");
    expect(location.pathname).toBe("/d/b");
  });

  it("leaves the URL to the first load while there is no deck", async () => {
    history.replaceState(null, "", "/d/a");
    history.pushState(null, "", "/d/b");
    await back();
    expect(location.pathname).toBe("/d/a");
    expect(leaveDeck).not.toHaveBeenCalled();
    show("a");
    expect(location.pathname).toBe("/d/a");
  });
});
