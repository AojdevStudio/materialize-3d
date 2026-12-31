import { defineConfig, devices } from "@playwright/test";

// Tests run against the production build served under a subpath, which also proves
// SITE_BASE works: every asset and link must resolve below /materialize-3d/.
export const base = "/materialize-3d/";

export default defineConfig({
  testDir: "tests",
  globalSetup: "./tests/preview-server.ts",
  fullyParallel: true,
  // Headless Chrome may draw the 3D view in software, and one software-drawn page already keeps every core busy.
  // More pages at once finish no sooner: each test only runs slower, past its timeout on a loaded machine.
  workers: 2,
  reporter: "list",
  use: {
    ...devices["Desktop Chrome"],
    channel: "chrome",
    launchOptions: { chromiumSandbox: true },
    viewport: { width: 1440, height: 900 },
  },
  // The axe scans run last, one at a time, when no other page draws. Beside a second software-drawn 3D view, the
  // view loads so much later that a scan passes the 30 s test limit (#520). `teardown` runs them after the other
  // tests even when one of those fails, which `dependencies` would not.
  projects: [
    { name: "page", grepInvert: /axe reports/, teardown: "axe" },
    { name: "axe", grep: /axe reports/, workers: 1 },
  ],
});
