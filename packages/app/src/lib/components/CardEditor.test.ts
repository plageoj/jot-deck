import { fireEvent, render } from "@testing-library/svelte";
import { afterEach, describe, it, expect, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { getCM, Vim } from "@replit/codemirror-vim";
import CardEditor from "./CardEditor.svelte";
import { settingsStore } from "#lib/settings.svelte.ts";
import type { EditEntry, OpenEditor } from "#lib/types.ts";

const CONTENT = "first line\nsecond line";
/** End of the first line — Normal mode would clamp this onto the "e". */
const FIRST_LINE_END = "first line".length;

function mountEditor(
  entry: EditEntry,
  onSave = vi.fn(async (_content: string, _release: boolean, _cursor: number) => true),
): EditorView {
  const { container } = render(CardEditor, {
    props: {
      content: CONTENT,
      entry,
      onSave,
      onCancel: vi.fn(async () => true),
    },
  });
  const dom = container.querySelector<HTMLElement>(".cm-editor");
  const view = dom && EditorView.findFromDOM(dom);
  if (!view) throw new Error("CodeMirror view was not mounted");
  return view;
}

afterEach(() => {
  settingsStore.state.vimEnabled = false;
});

describe("CardEditor entry position", () => {
  describe("with Vim enabled", () => {
    it("`start` lands in Insert mode before the first character", () => {
      settingsStore.state.vimEnabled = true;
      const view = mountEditor("start");

      expect(view.state.selection.main.head).toBe(0);
      expect(getCM(view)?.state.vim?.insertMode).toBe(true);
    });

    it("`end` lands in Insert mode after the last character", () => {
      settingsStore.state.vimEnabled = true;
      const view = mountEditor("end");

      expect(view.state.selection.main.head).toBe(CONTENT.length);
      expect(getCM(view)?.state.vim?.insertMode).toBe(true);
    });

    it("a remembered offset at a line end survives Normal mode's clamp", () => {
      settingsStore.state.vimEnabled = true;
      const view = mountEditor(FIRST_LINE_END);

      expect(view.state.selection.main.head).toBe(FIRST_LINE_END);
      expect(getCM(view)?.state.vim?.insertMode).toBe(true);
    });
  });

  describe("with Vim disabled", () => {
    it("`start` places the caret before the first character", () => {
      expect(mountEditor("start").state.selection.main.head).toBe(0);
    });

    it("`end` places the caret after the last character", () => {
      expect(mountEditor("end").state.selection.main.head).toBe(CONTENT.length);
    });

    it("a remembered offset is clamped to the content", () => {
      expect(mountEditor(999).state.selection.main.head).toBe(CONTENT.length);
    });
  });

  it.each([
    [CONTENT, CONTENT, false],
    [CONTENT, "changed", true],
    [CONTENT, "", true],
    ["", " ", false],
    ["", "new", true],
  ])("with %j saved and %j typed, has unsaved changes: %s", (content, typed, isUnsaved) => {
    const onRegisterEditor = vi.fn((_editor: OpenEditor | null) => {});
    const { container } = render(CardEditor, {
      props: {
        content,
        onSave: vi.fn(async () => true),
        onCancel: vi.fn(async () => true),
        onRegisterEditor,
      },
    });
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: typed } });
    expect(onRegisterEditor.mock.calls[0][0]!.hasUnsavedChanges()).toBe(isUnsaved);
  });

  it("reports the cursor offset when saving", async () => {
    const onSave = vi.fn(async (_content: string, _release: boolean, _cursor: number) => true);
    const view = mountEditor(FIRST_LINE_END, onSave);

    await fireEvent.keyDown(view.contentDOM, { key: "Enter", ctrlKey: true });

    expect(onSave).toHaveBeenCalledWith(CONTENT, true, FIRST_LINE_END);
  });

  describe("Cmd+Enter", () => {
    afterEach(() => vi.restoreAllMocks());

    async function pressCmdEnter(platform: string, prepare = (_view: EditorView) => {}) {
      vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
      const onSave = vi.fn(async (_content: string, _release: boolean, _cursor: number) => true);
      const view = mountEditor("start", onSave);
      prepare(view);
      await fireEvent.keyDown(view.contentDOM, { key: "Enter", metaKey: true });
      return onSave;
    }

    it("saves and exits on macOS", async () => {
      expect(await pressCmdEnter("MacIntel")).toHaveBeenCalledWith(CONTENT, true, 0);
    });

    it("saves and exits on macOS from Vim's Insert and Normal modes", async () => {
      settingsStore.state.vimEnabled = true;
      expect(await pressCmdEnter("MacIntel")).toHaveBeenCalledWith(CONTENT, true, 0);
      const onSave = await pressCmdEnter("MacIntel", (view) => {
        const cm = getCM(view);
        if (!cm) throw new Error("Vim is not attached");
        Vim.handleKey(cm, "<Esc>", "user");
        expect(cm.state.vim?.insertMode).toBe(false);
      });
      expect(onSave).toHaveBeenCalledWith(CONTENT, true, 0);
    });

    it("does not save with the Win key", async () => {
      expect(await pressCmdEnter("Win32")).not.toHaveBeenCalled();
    });
  });

  it("reports the cursor offset when saving with `:w`", () => {
    settingsStore.state.vimEnabled = true;
    const onSave = vi.fn(async (_content: string, _release: boolean, _cursor: number) => true);
    const view = mountEditor(FIRST_LINE_END, onSave);
    const cm = getCM(view);
    if (!cm?.state.vim) throw new Error("Vim is not attached");

    // Vim state is present once attached, which handleEx's narrower type expects.
    Vim.handleEx(cm as Parameters<typeof Vim.handleEx>[0], "w");

    expect(onSave).toHaveBeenCalledWith(CONTENT, false, FIRST_LINE_END);
  });
});

describe("CardEditor while a save waits", () => {
  const type = (view: EditorView, insert: string) => view.dispatch({ changes: { from: 0, insert } });

  afterEach(() => vi.unstubAllGlobals());

  it("takes no text that closing the editor would lose, until the save fails", async () => {
    let finish!: (saved: boolean) => void;
    const view = mountEditor(
      "start",
      vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve))),
    );
    type(view, "a");
    fireEvent.keyDown(view.contentDOM, { key: "Enter", ctrlKey: true });
    type(view, "b");
    expect(view.state.doc.toString()).toBe(`a${CONTENT}`);

    finish(false);
    await Promise.resolve();
    await Promise.resolve();
    type(view, "c");
    expect(view.state.doc.toString()).toBe(`ca${CONTENT}`);
  });

  it("goes on taking text in the desktop app, where saving does not wait", () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    const view = mountEditor("start", vi.fn(() => new Promise<boolean>(() => {})));
    fireEvent.keyDown(view.contentDOM, { key: "Enter", ctrlKey: true });
    type(view, "b");
    expect(view.state.doc.toString()).toBe(`b${CONTENT}`);
  });
});
