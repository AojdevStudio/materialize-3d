import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// The iPhone and iPad window. src-mobile/tauri.conf.json loads its build.
export default defineConfig(({ mode }) => {
  // The app's CSP blocks any host it does not name, so a build whose PostHog host is missing from connect-src would ask
  // about usage data and then send nothing. The build stops instead.
  const host = loadEnv(mode, fileURLToPath(new URL('src/mobile', import.meta.url)), 'VITE_').VITE_POSTHOG_HOST
  if (host) {
    const csp: string = JSON.parse(readFileSync(new URL('src-mobile/tauri.conf.json', import.meta.url), 'utf8')).app.security.csp
    const connect = csp.split(';').find((rule) => rule.trim().startsWith('connect-src '))?.trim().split(/\s+/) ?? []
    // A path, a query, or a trailing slash makes the host differ from its origin, as the release script refuses too.
    const origin = URL.canParse(host) && new URL(host).protocol === 'https:' && new URL(host).origin === host ? host : null
    if (origin === null || !connect.includes(origin)) throw new Error(`VITE_POSTHOG_HOST ${host} is not an https:// origin in connect-src of the CSP in src-mobile/tauri.conf.json.`)
  }
  return {
    plugins: [react()],
    root: 'src/mobile',
    base: './',
    clearScreen: false,
    build: { outDir: '../../dist-mobile', emptyOutDir: true },
  }
})
