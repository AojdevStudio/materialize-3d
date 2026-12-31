import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { preview, type PreviewServer } from "vite";
import { base } from "../playwright.config.ts";

const siteDir = path.resolve(import.meta.dirname, "..");
const STARTUP_TIMEOUT_MS = 120_000;
const READY_TIMEOUT_MS = 15_000;
const BIND_ATTEMPTS = 3;

function isPortCollision(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  return code === "EADDRINUSE" || /already in use/i.test(error.message);
}

async function startPreview(): Promise<PreviewServer> {
  process.env.SITE_BASE = base;
  let lastError: unknown;
  for (let attempt = 1; attempt <= BIND_ATTEMPTS; attempt++) {
    try {
      return await preview({
        configFile: path.resolve(siteDir, "vite.config.ts"),
        base,
        preview: {
          host: "127.0.0.1",
          port: 0,
          strictPort: false,
        },
      });
    } catch (error) {
      lastError = error;
      if (!isPortCollision(error) || attempt === BIND_ATTEMPTS) throw error;
    }
  }
  throw lastError;
}

/**
 * Builds the site under SITE_BASE and serves dist/ on an ephemeral loopback port (port 0,
 * with a small retry for Vite's internal probe-then-bind window) so concurrent Playwright runs
 * on the same host do not collide on a fixed preview port (#448).
 */
export default async function globalSetup() {
  execFileSync("bun", ["run", "build"], {
    cwd: siteDir,
    env: { ...process.env, SITE_BASE: base },
    stdio: "inherit",
    timeout: STARTUP_TIMEOUT_MS,
  });

  const server = await startPreview();

  try {
    const address = server.httpServer.address();
    if (!address || typeof address === "string" || address.port <= 0) {
      throw new Error(`Expected preview server to bind an ephemeral TCP port, got ${String(address)}`);
    }

    const { port } = address as AddressInfo;
    const previewUrl = `http://127.0.0.1:${port}${base}`;
    const response = await fetch(previewUrl, { signal: AbortSignal.timeout(READY_TIMEOUT_MS) });
    if (!response.ok) {
      throw new Error(`Preview server at ${previewUrl} answered HTTP ${response.status}`);
    }

    process.env.SITE_PREVIEW_URL = previewUrl;
  } catch (error) {
    await server.close();
    throw error;
  }

  return async () => {
    await server.close();
  };
}
