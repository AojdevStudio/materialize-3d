import { defineConfig, devices } from "@playwright/test";

// Tests run against the production build served under a subpath, which also proves
// SITE_BASE works: every asset and link must resolve below /materialize-3d/.
export const base = "/materialize-3d/";
// Not 4173, Vite's default preview port. Any other project's `vite preview` on a shared host
// takes 4173, and --strictPort then stops this run at once (#443).
const port = 14173;

export default defineConfig({
  testDir: "tests",
  fullyParallel: true,
  // Headless Chrome may draw the 3D view in software, and one software-drawn page already keeps every core busy.
  // More pages at once finish no sooner: each test only runs slower, past its timeout on a loaded machine.
  workers: 2,
  reporter: "list",
  use: {
    baseURL: `http://127.0.0.1:${port}${base}`,
    ...devices["Desktop Chrome"],
    channel: "chrome",
    launchOptions: { chromiumSandbox: true },
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: `bun run build && bunx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    env: { SITE_BASE: base },
    url: `http://127.0.0.1:${port}${base}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
