import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/tests/setup.ts'],
    // Host load, not the code, pushes UI tests past the 5 s default (#384, #418). The slowest
    // non-race test takes 2.3 s alone, 3.1 s with three suites at once, and 8.4 s on a loaded
    // shared host. 30 s leaves room for that load, and a real hang still fails.
    testTimeout: 30_000,
    css: {
      modules: {
        classNameStrategy: 'non-scoped',
      },
    },
  },
})
