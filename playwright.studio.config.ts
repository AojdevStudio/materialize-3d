import { defineConfig } from '@playwright/test'
import { createServer } from 'node:net'

// The desktop window's usage data tests run against its production build with the real posthog-js, with Rust and the
// sidecar faked inside the page.
// The preview takes a port the system says is free, so runs in other worktrees on one host never collide. Workers load
// this file again, and they inherit the environment, so they read the same port.
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer().once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('No port was given.'))))
    })
  })
process.env.M3D_STUDIO_PORT ??= String(await freePort())
const port = Number(process.env.M3D_STUDIO_PORT)
// The build has a PostHog project, so the usage data ask shows and the real posthog-js runs. The host is PostHog US
// Cloud, and every test answers each request to it in the page, so nothing leaves this machine. Set here, not from the
// shell, so a real key never reaches a test.
process.env.VITE_POSTHOG_KEY = 'phc_layout_check'
process.env.VITE_POSTHOG_HOST = 'https://us.i.posthog.com'

export default defineConfig({
  testDir: 'src/studio',
  testMatch: '*.spec.ts',
  fullyParallel: true,
  workers: 2,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}/`,
    channel: 'chrome',
    launchOptions: { chromiumSandbox: true },
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    command: `bun run build && bunx vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}/`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
