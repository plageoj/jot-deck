import { test, expect, type Page } from "@playwright/test";
import { waitForAppLoad } from "./e2e-helpers";

// The Activity view only has content in the desktop app, so this fakes the
// Tauri commands it needs. What a restore does to the database is covered by
// the tests in crates/core/repository/restore.rs.
async function fakeDesktop(page: Page, { agentText = "Agent's text", userText = "My own later edit", restoreMs = 0, addedCard = false } = {}) {
  await page.addInitScript(({ agentText, userText, restoreMs, addedCard }) => {
    const now = "2026-01-01T00:00:00Z";
    const deck = { id: "d", name: "Work", sort_order: "created_desc", created_at: now, updated_at: now };
    const column = {
      id: "col", deck_id: "d", name: "Inbox", position: 0, description: null, private: false,
      created_at: now, updated_at: now, deleted_at: null,
    };
    const card = (id: string, content: string, position: number) => ({
      id, column_id: "col", content, score: 0, position, created_at: now, updated_at: now,
      deleted_at: null, deleted_with_column: false, locked_by: null, locked_at: null,
    });
    const cards = [
      card("a", "Plan\n- ship on Friday\n- tell the team", 0),
      card("b", userText, 1),
    ];
    const change = (id: string, target_id: string, before: string, after: string) => ({
      id, deck_id: "d", target_kind: "card", target_id, op: "patch_card",
      before: { content: before }, after: { content: after },
      author: { source: "mcp", id: "conn", label: "Claude Code" }, created_at: now,
    });
    const changes = [
      change("change-a", "a", "Plan\n- ship on Monday\n- tell the team", cards[0].content),
      change("change-b", "b", "Original text", agentText),
    ];
    if (addedCard) {
      // Restoring the only change removes the last card.
      cards.push(card("c", "Added by the agent", 2));
      changes.splice(0, changes.length, {
        ...change("change-c", "c", "", "Added by the agent"),
        op: "append_card",
      });
    }
    type RestoreArgs = { changeIds: string[]; confirmed?: object };
    const restore = async ({ changeIds, confirmed }: RestoreArgs) => {
      await new Promise((resolve) => setTimeout(resolve, restoreMs));
      const results = changeIds.map((change_id) => {
        if (change_id === "change-c") {
          cards.pop();
          return { change_id, status: "restored", placed_at_end: false };
        }
        const target = change_id === "change-a" ? cards[0] : cards[1];
        const { before, after } = changes.find((c) => c.id === change_id)!;
        if (target.content !== after.content && !confirmed) {
          return { change_id, status: "changed", current: { content: target.content } };
        }
        target.content = before.content;
        return { change_id, status: "restored", placed_at_end: false };
      });
      const restored = results.filter((r) => r.status === "restored");
      return { results, undo: restored.map(() => ({ kind: "set_content" })) };
    };
    const commands: Record<string, (args: never) => unknown> = {
      get_all_decks: () => [deck],
      get_deck_snapshot: () => ({
        columns: [column],
        cardsByColumn: { col: structuredClone(cards) },
        tags: [],
        rewrittenCardIds: cards[0].content.includes("Friday") ? ["a"] : [],
      }),
      list_activity: ({ cardId }: { cardId: string | null }) => ({
        changes: changes.filter((c) => !cardId || c.target_id === cardId),
        labels: Object.fromEntries(cards.map((c) => [c.id, c.content])),
        has_more: false,
      }),
      restore_changes: restore,
      list_reporters: () => [],
      get_settings: () => null,
      "plugin:app|name": () => "Jot Deck",
      "plugin:event|listen": () => 1,
    };
    let callbackId = 0;
    Object.assign(globalThis, {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: never) => (await commands[command]?.(args)) ?? null,
        transformCallback: () => ++callbackId,
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      },
    });
  }, { agentText, userText, restoreMs, addedCard });
}

test.describe("Activity", () => {
  test("restores external changes by keyboard and returns focus to the board", async ({ page }) => {
    await fakeDesktop(page);
    await waitForAppLoad(page);
    await expect(page.locator(".card-rewritten")).toHaveCount(1);

    await page.keyboard.press("Shift+T");
    const dialog = page.getByRole("dialog", { name: "Activity" });
    await expect(dialog.locator(".palette-item")).toHaveCount(3);
    await expect(dialog.locator(".palette-input")).toBeFocused();

    // The whole group: the card edited since is skipped and reported.
    await page.keyboard.press("Enter");
    await expect(dialog.locator(".palette-detail")).toContainText("Restored 1 of 2.");
    await expect(page.locator(".card").first()).toContainText("ship on Monday");
    await expect(page.locator(".card-rewritten")).toHaveCount(0);

    // The skipped one shows what would be replaced; Enter confirms.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(dialog.locator(".diff-line.removed")).toContainText("My own later edit");
    await page.keyboard.press("Enter");
    await expect(page.locator(".card").nth(1)).toContainText("Original text");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("j");
    await expect(page.locator(".card.focused")).toHaveCount(1);
  });

  test("brings the overwrite confirmation into view after a long diff", async ({ page }) => {
    const lines = (name: string) =>
      Array.from({ length: 200 }, (_, i) => `${name} line ${i}`).join("\n");
    await fakeDesktop(page, { agentText: lines("agent"), userText: lines("my") });
    await waitForAppLoad(page);
    await page.keyboard.press("Shift+T");
    const dialog = page.getByRole("dialog", { name: "Activity" });
    const pane = dialog.locator(".palette-detail");
    await expect(dialog.locator(".palette-item")).toHaveCount(3);

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(pane).toContainText("agent line 199");
    await page.keyboard.press("PageDown");
    await expect.poll(() => pane.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);

    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toBeInViewport();
    await expect(page.locator(".card").nth(1)).toContainText("my line 0");
  });

  test("keeps the keyboard working after a restore by mouse", async ({ page }) => {
    await fakeDesktop(page);
    await waitForAppLoad(page);
    await page.keyboard.press("Shift+T");
    const dialog = page.getByRole("dialog", { name: "Activity" });
    const input = dialog.locator(".palette-input");
    await dialog.locator(".palette-item").nth(2).click();

    await dialog.getByRole("button", { name: /^Restore ⏎/ }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(input).toBeFocused();
    await dialog.getByRole("button", { name: "Restore anyway" }).click();
    await expect(page.locator(".card").nth(1)).toContainText("Original text");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("ignores the board and a second restore while one is running", async ({ page }) => {
    await fakeDesktop(page, { restoreMs: 1500 });
    await waitForAppLoad(page);
    await page.keyboard.press("Shift+T");
    const dialog = page.getByRole("dialog", { name: "Activity" });
    await expect(dialog.locator(".palette-item")).toHaveCount(3);
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("button", { name: "Working…" })).toBeDisabled();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Restoring…")).toBeVisible();
    await expect(dialog.locator(".palette-detail")).toContainText("Restored 1 of 2.");
    await expect(page.getByText("Restoring…")).toHaveCount(0);
    await expect(dialog.locator(".palette-input")).toBeFocused();
  });

  test("keeps the focus on a card when a restore ends after the view was closed", async ({ page }) => {
    await fakeDesktop(page, { restoreMs: 1000, addedCard: true });
    await waitForAppLoad(page);
    await expect(page.locator(".card")).toHaveCount(3);
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await page.keyboard.press("j");
    await expect(page.locator(".card").nth(2)).toHaveClass(/focused/);

    await page.keyboard.press("Shift+T");
    const dialog = page.getByRole("dialog", { name: "Activity" });
    await expect(dialog.locator(".palette-item")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(page.locator(".card")).toHaveCount(3);

    await expect(page.locator(".card")).toHaveCount(2);
    await expect(page.locator(".card").nth(1)).toHaveClass(/focused/);
  });

  test("t lists only the focused card's history", async ({ page }) => {
    await fakeDesktop(page);
    await waitForAppLoad(page);
    await page.keyboard.press("j");
    await page.keyboard.press("t");
    const dialog = page.getByRole("dialog", { name: "Card history" });
    await expect(dialog.locator(".palette-item")).toHaveCount(1);
    await expect(dialog.locator(".diff-line.removed")).toContainText("ship on Monday");
  });

  test("points to the desktop app in a browser", async ({ page }) => {
    await waitForAppLoad(page);
    await page.keyboard.press("Shift+T");
    const dialog = page.getByRole("dialog", { name: "Activity" });
    await expect(dialog.getByRole("link", { name: "Download the desktop app" })).toBeVisible();
    await expect(dialog.locator(".palette-item")).toHaveCount(0);
  });
});
