import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  globalSetup: "./tests/e2e/global-setup.ts",
  outputDir: "test-results",
  // Seven parallel browsers on a shared machine make a page take several times longer than alone; these limits
  // are for that, not for a slow app (a test alone takes a few seconds).
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL,
    trace: "off",
    // The app registers a service worker in production builds. A worker with a fetch handler hides requests from
    // page.route and context.route, which many specs use to slow or cut responses. Only pwa.spec.ts allows it.
    serviceWorkers: "block",
    screenshot: "only-on-failure",
    // Optional: use an installed branded browser (e.g. PW_CHANNEL=msedge) instead of the
    // downloaded pinned Chromium build. CI uses the pinned build.
    ...(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {}),
    // A test presses play from script, with no real click. The pinned Chromium blocks that by default (Edge does
    // not), so the recording test passed locally and failed in CI. Treat scripted play like a person's click.
    launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
  },
  projects: [
    // Signs every seeded role in once per project and saves the state the tests reuse (tests/e2e/auth.setup.ts).
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    { name: "desktop", dependencies: ["setup"], use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "mobile", dependencies: ["setup"], use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } } },
  ],
  webServer: {
    command: `pnpm exec next start -p ${PORT}`,
    url: `${baseURL}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // S6 B8: a SYNTHETIC Google configuration so the Connect button and the start and callback routes exist in the browser
    // suite. Nothing here reaches Google: the browser suite stops the redirect to accounts.google.com itself. The key is
    // built at run time (32 bytes of 7), never written down.
    env: {
      GOOGLE_CLIENT_ID: "e2e-client.example",
      GOOGLE_CLIENT_SECRET: "e2e-synthetic-secret-not-real",
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      APP_BASE_URL: baseURL,
      // P50: a SYNTHETIC Phonic key so the receptionist screen shows its connected state. No spec confirms a publish (that
      // would call Phonic), so nothing here reaches api.phonic.ai.
      PHONIC_API_KEY: "e2e-synthetic-phonic-key-not-real",
      // Port 9 (discard) on this machine: a request that slipped through would go nowhere, never to api.phonic.ai.
      PHONIC_BASE_URL: "http://127.0.0.1:9/v1",
    },
  },
});
