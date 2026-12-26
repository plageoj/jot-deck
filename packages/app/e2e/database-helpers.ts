import { expect, type BrowserContext, type Page } from "@playwright/test";
import { BROWSER_DATABASE } from "../src/lib/db/browser-database";
import type { DatabaseBackend } from "../src/lib/db/types";

/** Open a tab and wait for its board. */
export async function openTab(context: BrowserContext, url = "/"): Promise<Page> {
  const page = await context.newPage();
  await page.goto(url);
  // The first page a dev server serves can take long.
  await expect(page.locator(".column").first()).toBeVisible({ timeout: 30_000 });
  return page;
}

/**
 * Call the saved database from a tab, the way the app does. On a dev server
 * that saw the app's source change, this may use a Worker of its own, so do not
 * use it with a database in memory.
 */
export function callDatabase<K extends keyof DatabaseBackend>(
  page: Page,
  operation: K,
  ...args: Parameters<Required<DatabaseBackend>[K]>
): Promise<Awaited<ReturnType<Required<DatabaseBackend>[K]>>> {
  return page.evaluate(
    async ([operation, args]) => {
      const path = "/src/lib/db/index.ts";
      const { getDatabase } = await import(/* @vite-ignore */ path);
      return (await getDatabase())[operation](...args);
    },
    [operation, args] as const,
  );
}

/** Run `code` in the database Workers started from now on, before the app's. */
export async function patchWorker(target: Page | BrowserContext, code: string): Promise<void> {
  await target.route(/db-worker\.ts/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `${code}\n${await response.text()}` });
  });
}

/** Lets a tab lose the messages about changes, as a browser may do while the tab
 * is frozen. `patch` is for `patchWorker`. */
export const loseChangeMessages = {
  patch: `
    const listen = BroadcastChannel.prototype.addEventListener;
    BroadcastChannel.prototype.addEventListener = function (type, listener) {
      listen.call(this, type, (event) => {
        if (!(self.losesChanges && event.data.type === "changed")) listener(event);
      });
    };`,
  async set(page: Page, isLosing: boolean): Promise<void> {
    await databaseWorker(page).evaluate((isLosing) => {
      Object.assign(self, { losesChanges: isLosing });
    }, isLosing);
  },
};

export async function countDecks(page: Page): Promise<number> {
  return (await callDatabase(page, "getAllDecks")).length;
}

export async function firstColumn(page: Page) {
  const [deck] = await callDatabase(page, "getAllDecks");
  const [column] = await callDatabase(page, "getColumnsByDeck", deck.id);
  return column;
}

/** Name of the deck shown by the tab that has the database open. */
export function leaderDeck(page: Page): Promise<string | undefined> {
  return page.evaluate(async () => {
    const { held = [] } = await navigator.locks.query();
    const leader = held.find(({ name }) => name === "jot-deck:leader");
    const prefix = "jot-deck:deck:";
    return held
      .find(({ name, clientId }) => clientId === leader?.clientId && name?.startsWith(prefix))
      ?.name?.slice(prefix.length);
  });
}

function databaseWorker(page: Page) {
  const worker = page.workers().find((worker) => worker.url().includes("db-worker"));
  if (!worker) throw new Error("The tab has no database worker");
  return worker;
}

/** Keep the tab's database Worker busy until the tab is closed. Returns once it
 * is: a request sent before that would still be answered. */
export async function hang(page: Page): Promise<void> {
  const worker = databaseWorker(page);
  const channel = "e2e:hanging";
  await page.evaluate((channel) => {
    const isHanging = new Promise((resolve) => {
      new BroadcastChannel(channel).onmessage = resolve;
    }).then(() => {});
    Object.assign(window, { isHanging });
  }, channel);
  // Never settles, except by failing when the tab is closed.
  worker
    .evaluate((channel) => {
      new BroadcastChannel(channel).postMessage(null);
      for (;;);
    }, channel)
    .catch(() => {});
  await page.evaluate(() => (window as unknown as { isHanging: Promise<void> }).isHanging);
}

/** Pages of a headless browser are all visible, so pretend. */
export async function setVisibility(page: Page, state: "visible" | "hidden"): Promise<void> {
  await page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

/** Run SQL on the saved database while no tab of the app is open. */
export async function runSql(context: BrowserContext, sql: string): Promise<unknown[][]> {
  const page = await context.newPage();
  // Same origin, but not the app.
  await page.goto("/favicon.png");
  const rows = await page.evaluate(
    ([sql, { vfs, directory, file }]) => {
      const source = `
        import init from "${location.origin}/@id/@sqlite.org/sqlite-wasm";
        onmessage = async ({ data }) => {
          try {
            const sqlite3 = await init();
            const pool = await sqlite3.installOpfsSAHPoolVfs({
              name: data.vfs, directory: data.directory, preserveOnInitFailure: true,
            });
            const db = new pool.OpfsSAHPoolDb(data.file);
            const rows = db.exec({ sql: data.sql, rowMode: "array", returnValue: "resultRows" });
            db.close();
            pool.pauseVfs();
            postMessage({ rows });
          } catch (error) {
            postMessage({ error: String(error) });
          }
        };`;
      const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      const worker = new Worker(url, { type: "module" });
      return new Promise<unknown[][]>((resolve, reject) => {
        worker.onmessage = ({ data }) => {
          worker.terminate();
          if (data.error) reject(new Error(data.error));
          else resolve(data.rows);
        };
        worker.onerror = (event) => reject(new Error(event.message || "Worker failed to load"));
        worker.postMessage({ sql, vfs, directory, file });
      });
    },
    [sql, BROWSER_DATABASE] as const,
  );
  await page.close();
  return rows;
}
