import { fireEvent, render, screen } from "@testing-library/svelte";
import { tick } from "svelte";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { threeColumnBoard } from "#lib/__fixtures__/boards.ts";
import { DEFAULT_SETTINGS, settingsStore, type TutorialState } from "#lib/settings.svelte.ts";
import { signatureOf, DEFAULT_KEYBINDINGS } from "#lib/keybindings.ts";
import { TUTORIAL_VERSION } from "#lib/tutorial/steps.ts";
import Tutorial from "./Tutorial.svelte";

vi.mock("#lib/db/index.ts", async () => {
  const { mockBackend } = await import("#lib/__fixtures__/boardBackend.ts");
  return { getDatabase: async () => mockBackend, isTauri: () => false };
});

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});

const button = (name: string) => screen.getByRole("button", { name });
const progress = () => document.querySelector(".progress")?.textContent;
const saved = () => settingsStore.state.tutorial;

async function open(entry: "firstLaunch" | "manual", tutorial: Partial<TutorialState> = {}) {
  settingsStore.state = {
    ...DEFAULT_SETTINGS,
    tutorial: { ...DEFAULT_SETTINGS.tutorial, ...tutorial },
  };
  settingsStore.applyKeybindings();
  const board = await threeColumnBoard();
  board.focus.focusMode = "column";
  const onClose = vi.fn();
  const view = render(Tutorial, { props: { entry, ...board, onClose } });
  await tick();
  return { ...board, onClose, ...view };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("Tutorial entry", () => {
  it("offers the tour on first launch and remembers the answer", async () => {
    const { onClose } = await open("firstLaunch");
    await fireEvent.click(button("Skip for now"));
    expect(onClose).toHaveBeenCalledOnce();
    expect(saved()).toMatchObject({ prompted: true, completed: false, lastStep: 0 });
  });

  it("takes Escape on the offer for a skip, and keeps keys off the board", async () => {
    const { onClose } = await open("firstLaunch");
    const bubbled = vi.fn();
    document.body.addEventListener("keydown", bubbled);
    await fireEvent.keyDown(button("Start tutorial"), { key: "j" });
    document.body.removeEventListener("keydown", bubbled);
    expect(bubbled).not.toHaveBeenCalled();
    screen.getByRole<HTMLDialogElement>("dialog").close();
    expect(onClose).toHaveBeenCalledOnce();
    expect(saved().prompted).toBe(true);
  });

  it("starts at the first step when nothing was left unfinished", async () => {
    await open("manual", { completed: true, version: TUTORIAL_VERSION });
    expect(progress()).toBe("1 / 11");
  });

  it("asks whether to continue an unfinished run", async () => {
    await open("manual", { lastStep: 4, version: TUTORIAL_VERSION });
    expect(screen.getByText("You left at step 4 of 11.")).toBeTruthy();
    await fireEvent.click(button("Continue"));
    expect(progress()).toBe("4 / 11");
  });

  it("can start an unfinished run over", async () => {
    await open("manual", { lastStep: 4, version: TUTORIAL_VERSION });
    await fireEvent.click(button("Start over"));
    expect(progress()).toBe("1 / 11");
    expect(saved().lastStep).toBe(1);
  });

  it.each([
    { lastStep: 4, version: TUTORIAL_VERSION + 1 },
    { lastStep: 99, version: TUTORIAL_VERSION },
  ])("does not resume a step it no longer knows: %o", async (tutorial) => {
    await open("manual", tutorial);
    expect(progress()).toBe("1 / 11");
  });
});

describe("TutorialGuide", () => {
  it("saves progress and completion", async () => {
    const { onClose } = await open("manual");
    await fireEvent.click(button("Next"));
    expect(saved().lastStep).toBe(2);
    for (let step = 2; step < 11; step++) {
      await fireEvent.click(screen.getByRole("button", { name: /^(Skip step|Next)$/ }));
    }
    expect(progress()).toBe("11 / 11");
    expect(screen.queryByRole("button", { name: "Exit tutorial" })).toBeNull();
    await fireEvent.click(button("Finish"));
    expect(onClose).toHaveBeenCalledOnce();
    expect(saved()).toEqual({
      prompted: true,
      completed: true,
      lastStep: 0,
      version: TUTORIAL_VERSION,
    });
  });

  it("follows board focus without touching keys", async () => {
    const { focus } = await open("manual");
    await fireEvent.click(button("Next"));
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(progress()).toBe("2 / 11");
    focus.focusedColumnIndex = 1;
    await tick();
    expect(progress()).toBe("3 / 11");
  });

  it("shows the key that works where the focus is", async () => {
    const { focus } = await open("manual");
    const columnOnly = DEFAULT_KEYBINDINGS.find(
      (b) => b.action === "moveRight" && b.modes.length === 1 && b.modes[0] === "column",
    );
    const signature = signatureOf(columnOnly!);
    settingsStore.setKeybindingOverride(signature, "z");
    await fireEvent.click(button("Next"));
    const keys = () => [...document.querySelectorAll(".hints kbd")].map((k) => k.textContent);
    expect(keys()).toContain("z");
    focus.focusMode = "card";
    await tick();
    expect(keys().length).toBeGreaterThan(0);
    expect(keys()).not.toContain("z");
  });

  it("gives the focus back to an open editor when it starts", async () => {
    const editor = document.createElement("div");
    editor.className = "card-editor";
    editor.innerHTML = '<div class="cm-content" tabindex="0"></div>';
    document.body.append(editor);
    await open("manual", { lastStep: 4, version: TUTORIAL_VERSION });
    await fireEvent.click(button("Continue"));
    expect(document.activeElement).toBe(editor.firstElementChild);
  });

  it("goes back with Backspace and the left arrow from the controls", async () => {
    await open("manual", { lastStep: 5, version: TUTORIAL_VERSION });
    await fireEvent.click(button("Continue"));
    await fireEvent.keyDown(button("Skip step"), { key: "Backspace" });
    await fireEvent.keyDown(button("Skip step"), { key: "ArrowLeft" });
    expect(progress()).toBe("3 / 11");
    expect(document.activeElement).toBe(button("Skip step"));
  });

  it("moves between the board and the controls with Tab", async () => {
    await open("manual");
    await fireEvent.click(button("Next"));
    expect(document.activeElement).toBe(document.body);
    await fireEvent.keyDown(document.body, { key: "Tab" });
    expect(document.activeElement).toBe(button("Skip step"));
    button("Exit tutorial").focus();
    await fireEvent.keyDown(button("Exit tutorial"), { key: "Tab" });
    expect(document.activeElement).toBe(document.body);
  });

  it("wraps Tab around while a step is read", async () => {
    await open("manual");
    button("Exit tutorial").focus();
    await fireEvent.keyDown(button("Exit tutorial"), { key: "Tab" });
    expect(document.activeElement).toBe(button("Next"));
    await fireEvent.keyDown(button("Next"), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(button("Exit tutorial"));
  });

  it("leaves a Tab that is already used, or pressed outside the board, alone", async () => {
    await open("manual");
    await fireEvent.click(button("Next"));
    const use = (event: Event) => event.preventDefault();
    document.body.addEventListener("keydown", use);
    await fireEvent.keyDown(document.body, { key: "Tab" });
    document.body.removeEventListener("keydown", use);
    expect(document.activeElement).toBe(document.body);
    const header = document.body.appendChild(document.createElement("button"));
    header.focus();
    await fireEvent.keyDown(header, { key: "Tab" });
    expect(document.activeElement).toBe(header);
  });

  it("asks before leaving and keeps the step to continue from", async () => {
    const { onClose } = await open("manual");
    await fireEvent.click(button("Next"));
    await fireEvent.keyDown(button("Skip step"), { key: "Escape" });
    await fireEvent.click(button("Cancel"));
    expect(onClose).not.toHaveBeenCalled();
    expect(progress()).toBe("2 / 11");
    await fireEvent.click(button("Exit tutorial"));
    await fireEvent.click(button("Exit"));
    expect(onClose).toHaveBeenCalledOnce();
    expect(saved()).toMatchObject({ completed: false, lastStep: 2 });
  });

  it("shows remapped keys, and another way when no key is left", async () => {
    await open("manual");
    await fireEvent.click(button("Next"));
    const keys = () => [...document.querySelectorAll(".hints kbd")].map((k) => k.textContent);
    expect(keys()).toEqual(["h", "l"]);
    for (const binding of DEFAULT_KEYBINDINGS) {
      if (binding.action !== "moveLeft" && binding.action !== "moveRight") continue;
      const remap = binding.sequence === "h" ? "z" : null;
      settingsStore.setKeybindingOverride(signatureOf(binding), remap);
    }
    await tick();
    expect(keys()).toContain("z");
    expect(keys()).not.toContain("l");
    for (const binding of DEFAULT_KEYBINDINGS) {
      if (binding.action !== "moveLeft") continue;
      settingsStore.setKeybindingOverride(signatureOf(binding), null);
    }
    await tick();
    expect(keys()).toEqual([]);
    expect(screen.getByText("Move between columns: click a column header")).toBeTruthy();
  });

  it("brings focus to the practice card before asking to delete it", async () => {
    const { data, focus } = await open("manual", { lastStep: 5, version: TUTORIAL_VERSION });
    await fireEvent.click(button("Continue"));
    data.onBoardEvent?.({ type: "cardCreated", cardId: "c-0-b" });
    await tick();
    for (let step = 6; step < 9; step++) await fireEvent.click(button("Skip step"));
    expect(progress()).toBe("9 / 11");
    expect([focus.focusMode, focus.focusedColumnIndex, focus.focusedCardIndex]).toEqual([
      "card",
      0,
      1,
    ]);
    focus.handleFocusColumn(2);
    await tick();
    await fireEvent.click(button("Go to the practice card"));
    expect([focus.focusMode, focus.focusedCardIndex]).toEqual(["card", 1]);
  });

  it("puts focus on the controls when the tutorial is asked for again", async () => {
    const { component } = await open("manual");
    await fireEvent.click(button("Next"));
    component.focusControls();
    expect(document.activeElement).toBe(button("Skip step"));
  });

  it("stops watching the board when closed", async () => {
    const { data, unmount } = await open("manual");
    expect(data.onBoardEvent).not.toBeNull();
    unmount();
    expect(data.onBoardEvent).toBeNull();
  });
});
