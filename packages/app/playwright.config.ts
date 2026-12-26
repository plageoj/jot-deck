import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://localhost:1420";
const demoURL = "http://localhost:1422";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: "html",
  // Increased timeout for demo tests
  timeout: 120000,
  use: {
    baseURL,
    // A remembered deck makes the app see a returning user, so the first-launch
    // tutorial prompt stays out of the way. Tests of the first launch clear this.
    storageState: {
      cookies: [],
      origins: [baseURL, demoURL].map((origin) => ({
        origin,
        localStorage: [{ name: "jot-deck:last-deck-id", value: "returning-user" }],
      })),
    },
    trace: "on-first-retry",
    // Enable video recording for demos
    video: "on",
    // Slow down actions for better demo visibility
    launchOptions: {
      slowMo: process.env.DEMO ? 100 : 0,
    },
  },
  projects: [
    {
      name: "chromium",
      testIgnore: "web-demo.spec.ts",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "web-demo",
      testMatch: "web-demo.spec.ts",
      use: { ...devices["Desktop Chrome"], baseURL: demoURL },
    },
  ],
  // Run the dev servers before tests: the app, and the web demo build of it
  webServer: [
    {
      command: "pnpm dev",
      url: baseURL,
      reuseExistingServer: !process.env.CI,
      timeout: 120000,
    },
    {
      command: "pnpm dev --port 1422",
      url: demoURL,
      env: { VITE_JOT_DECK_DEMO: "1", VITE_CACHE_DIR: "node_modules/.vite-demo" },
      reuseExistingServer: !process.env.CI,
      timeout: 120000,
    },
  ],
});
