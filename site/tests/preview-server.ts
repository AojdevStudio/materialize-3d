import { execFileSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { preview } from "vite";
import { base } from "../playwright.config.ts";

const siteDir = path.resolve(import.meta.dirname, "..");

/**
 * Builds the site under SITE_BASE and serves dist/ on an OS-assigned loopback port (port 0)
 * so concurrent Playwright runs on the same host never collide on a fixed preview port (#448).
 */
export default async function globalSetup() {
  execFileSync("bun", ["run", "build"], {
    cwd: siteDir,
    env: { ...process.env, SITE_BASE: base },
    stdio: "inherit",
  });

  process.env.SITE_BASE = base;
  const server = await preview({
    configFile: path.resolve(siteDir, "vite.config.ts"),
    base,
    preview: {
      host: "127.0.0.1",
      port: 0,
      strictPort: false,
    },
  });

  try {
    const address = server.httpServer.address();
    if (!address || typeof address === "string" || address.port <= 0) {
      throw new Error(`Expected preview server to bind an ephemeral TCP port, got ${String(address)}`);
    }

    const { port } = address as AddressInfo;
    const previewUrl = `http://127.0.0.1:${port}${base}`;
    const response = await fetch(previewUrl);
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
