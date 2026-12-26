<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { EditorView, keymap, placeholder } from "@codemirror/view";
  import { EditorSelection, EditorState } from "@codemirror/state";
  import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
  import { getCM, vim, Vim } from "@replit/codemirror-vim";
  import {
    autocompletion,
    acceptCompletion,
    startCompletion,
    completionStatus,
    type CompletionContext,
    type CompletionResult,
  } from "@codemirror/autocomplete";
  import { TAG_PATTERN, type EditEntry, type OpenEditor } from "#lib/types.ts";
  import { isTauri } from "#lib/db/index.ts";
  import { isMac } from "#lib/platform.ts";
  import { settingsStore } from "#lib/settings.svelte.ts";

  interface Props {
    content: string;
    entry?: EditEntry;
    onSave: (content: string, release: boolean, cursor: number) => Promise<boolean>;
    onCancel: () => Promise<boolean>;
    onExitEdit?: () => void;
    onRegisterEditor?: (editor: OpenEditor | null) => void;
    onTagSuggestions?: (prefix: string) => Promise<{ name: string }[]>;
  }

  let { content, entry = "start", onSave, onCancel, onExitEdit, onRegisterEditor, onTagSuggestions }: Props =
    $props();

  let editorContainer: HTMLDivElement;
  let view: EditorView | null = null;
  let cancelled = false;
  let exited = false;
  let terminalAction: Promise<boolean> | null = null;

  function getContent(): string {
    return view?.state.doc.toString() ?? content;
  }

  /** `content` is what was saved last. A new card left blank is discarded. */
  function hasUnsavedChanges(): boolean {
    const current = getContent();
    return current !== content && (current + content).trim() !== "";
  }

  function getCursor(): number {
    return view?.state.selection.main.head ?? 0;
  }

  function save() {
    void onSave(getContent(), false, getCursor());
  }

  function saveAndExit(): Promise<boolean> {
    if (terminalAction) return terminalAction;
    const action = onSave(getContent(), true, getCursor()).then((saved) => {
      if (saved) {
        exited = true;
        onExitEdit?.();
      } else if (terminalAction === action) {
        terminalAction = null;
      }
      return saved;
    });
    terminalAction = action;
    return action;
  }

  function cancel(): Promise<boolean> {
    if (terminalAction) return terminalAction;
    const action = onCancel().then((cancelledEdit) => {
      if (cancelledEdit) {
        cancelled = true;
        onExitEdit?.();
      } else if (terminalAction === action) {
        terminalAction = null;
      }
      return cancelledEdit;
    });
    terminalAction = action;
    return action;
  }

  function tagCompletionSource(
    context: CompletionContext,
  ): Promise<CompletionResult | null> | CompletionResult | null {
    const match = context.matchBefore(
      new RegExp(TAG_PATTERN.replace("+)", "*)")),
    );
    if (!match || match.from === match.to) return null;

    const prefix = match.text.slice(1); // remove '#'
    if (!onTagSuggestions) return null;

    return onTagSuggestions(prefix).then((tags) => ({
      from: match.from,
      options: tags.map((t) => ({
        label: `#${t.name}`,
        apply: `#${t.name} `,
        type: "keyword",
      })),
    }));
  }

  function initialCursor(): number {
    if (entry === "start") return 0;
    if (entry === "end") return content.length;
    return Math.min(Math.max(entry, 0), content.length);
  }

  onMount(() => {
    onRegisterEditor?.({ exit: saveAndExit, hasUnsavedChanges });
    const vimEnabled = settingsStore.state.vimEnabled;

    if (vimEnabled) {
      // Define custom Ex commands for Vim
      Vim.defineEx("w", "w", () => {
        save();
      });
      Vim.defineEx("wq", "wq", () => {
        void saveAndExit();
      });
      Vim.defineEx("q", "q", () => {
        // Discard changes and exit (don't save)
        void cancel();
      });
      Vim.defineEx("q!", "q!", () => {
        // Force quit (same as :q since we don't auto-save)
        void cancel();
      });
    }

    const saveKeys = isMac() ? ["Ctrl-Enter", "Cmd-Enter"] : ["Ctrl-Enter"];
    const customKeymap = keymap.of([
      ...saveKeys.map((key) => ({
        key,
        run: () => {
          void saveAndExit();
          return true;
        },
      })),
      // Without Vim, give users a non-mode keymap to leave the editor.
      // Escape discards the in-progress edit (matches `:q` semantics);
      // Ctrl-Enter above is the explicit save path.
      ...(vimEnabled
        ? []
        : [
            {
              key: "Escape",
              run: () => {
                void cancel();
                return true;
              },
            },
          ]),
    ]);

    const completionKeymap = keymap.of([
      { key: "Tab", run: acceptCompletion },
    ]);

    const theme = EditorView.theme({
      "&": {
        backgroundColor: "var(--card-bg)",
        color: "var(--text)",
        fontSize: "1rem",
        lineHeight: "var(--app-line-height, 1.5)",
      },
      ".cm-content": {
        caretColor: "var(--accent)",
        fontFamily: "inherit",
        padding: "0",
      },
      ".cm-cursor": {
        borderLeftColor: "var(--accent)",
        borderLeftWidth: "2px",
      },
      ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
        backgroundColor: "rgba(233, 69, 96, 0.3)",
      },
      ".cm-activeLine": {
        backgroundColor: "transparent",
      },
      ".cm-gutters": {
        display: "none",
      },
      "&.cm-focused": {
        outline: "none",
      },
      ".cm-scroller": {
        overflow: "auto",
      },
      ".cm-vim-panel": {
        backgroundColor: "var(--bg-tertiary)",
        color: "var(--text)",
        padding: "2px 8px",
        fontSize: "0.875rem",
        fontFamily: "monospace",
      },
      ".cm-vim-panel input": {
        backgroundColor: "transparent",
        color: "var(--text)",
        border: "none",
        outline: "none",
        fontFamily: "monospace",
        fontSize: "0.875rem",
      },
      ".cm-fat-cursor": {
        backgroundColor: "var(--accent) !important",
        color: "var(--bg-primary) !important",
      },
      "&:not(.cm-focused) .cm-fat-cursor": {
        backgroundColor: "transparent !important",
        outline: "1px solid var(--accent)",
      },
      ".cm-tooltip-autocomplete": {
        backgroundColor: "var(--bg-secondary, #16213e)",
        border: "1px solid var(--card-border, #0f3460)",
        borderRadius: "4px",
      },
      ".cm-tooltip-autocomplete ul li": {
        color: "var(--text, #e0e0e0)",
        padding: "2px 8px",
      },
      ".cm-tooltip-autocomplete ul li[aria-selected]": {
        backgroundColor: "var(--accent, #e94560)",
        color: "#fff",
      },
    });

    const tagTriggerRegex = new RegExp(
      TAG_PATTERN.replace("+)", "*)") + "$",
    );
    // Explicitly trigger completion on document changes containing '#'.
    // activateOnTyping relies on userEvent annotations that the Vim
    // extension may not set, so this listener ensures autocompletion
    // works reliably in Vim insert mode.
    const triggerCompletionOnTag = EditorView.updateListener.of((update) => {
      if (update.docChanged && completionStatus(update.state) === null) {
        const cursor = update.state.selection.main.head;
        const line = update.state.doc.lineAt(cursor);
        const textBefore = line.text.slice(0, cursor - line.from);
        if (tagTriggerRegex.test(textBefore)) {
          startCompletion(update.view);
        }
      }
    });

    const state = EditorState.create({
      doc: content,
      selection: EditorSelection.cursor(initialCursor()),
      extensions: [
        ...(vimEnabled ? [vim()] : []),
        customKeymap,
        completionKeymap,
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        autocompletion({
          override: [tagCompletionSource],
        }),
        triggerCompletionOnTag,
        // In the browser a save can wait long for another tab. The editor closes
        // once it is done, so text typed in the meantime would be lost.
        ...(isTauri() ? [] : [EditorState.changeFilter.of(() => terminalAction === null)]),
        placeholder("Start typing..."),
        theme,
        EditorView.lineWrapping,
        EditorView.domEventHandlers({
          blur: (event, editorView) => {
            // Check if focus moved to Vim command line panel
            const relatedTarget = event.relatedTarget as HTMLElement | null;
            if (relatedTarget) {
              // Check if the new focus target is within our editor container (e.g., Vim panel)
              const editorRoot = editorView.dom.closest(".card-editor");
              if (editorRoot?.contains(relatedTarget)) {
                return false; // Don't exit edit mode
              }
            }
            // Keep editing on blur - don't auto-save (Twitter-like behavior)
            // User must explicitly save with :w, :wq, or Ctrl+Enter (Cmd+Enter on macOS)
          },
        }),
      ],
    });

    view = new EditorView({
      state,
      parent: editorContainer,
    });

    view.focus();

    // Land in Insert mode like Vim's `i` / `a`. Normal mode clamps the cursor
    // onto the last character of a line, so re-place it once Insert mode
    // allows the end-of-line position.
    if (vimEnabled) {
      const cm = getCM(view);
      if (cm) {
        Vim.handleKey(cm, "i", "api");
        view.dispatch({ selection: EditorSelection.cursor(initialCursor()) });
      }
    }
  });

  onDestroy(() => {
    onRegisterEditor?.(null);
    // The route normally asks this editor to save before replacing it. Retain
    // this fallback for external unmounts, and keep its terminal callback
    // bound to this editor instance.
    if (view && !cancelled && !exited) {
      void saveAndExit();
    }
    view?.destroy();
  });
</script>

<div class="card-editor" bind:this={editorContainer}></div>

<style>
  .card-editor {
    min-height: 2em;
    width: 100%;
  }

  .card-editor :global(.cm-editor) {
    height: 100%;
  }

  .card-editor :global(.cm-scroller) {
    min-height: 1.4em;
  }
</style>
