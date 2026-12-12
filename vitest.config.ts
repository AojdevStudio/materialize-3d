import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/tests/setup.ts'],
    // Vitest's default, one worker per hardware thread but one, puts two workers on each core of a machine with two
    // threads per core, such as the shared Linux gate host. There they finish the suite no sooner, each test runs
    // slower, and other load pushes the slowest tests past their timeout (#384). Measured on that host, half the
    // threads kept the suite's time and lowered each test's. On one thread per core, as on Apple Silicon, it halves
    // the workers and leaves each test more of the machine.
    maxWorkers: '50%',
    css: {
      modules: {
        classNameStrategy: 'non-scoped',
      },
    },
  },
})
