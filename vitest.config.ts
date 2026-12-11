import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/tests/setup.ts'],
    // Vitest's default, one worker per hardware thread but one, puts two workers on each core of a machine with two
    // threads per core. They finish the suite no sooner, and each test runs at about half speed, so any other load
    // pushes the slower tests past their timeout (#384). One worker per two threads keeps the suite's time and halves
    // each test's.
    maxWorkers: '50%',
    css: {
      modules: {
        classNameStrategy: 'non-scoped',
      },
    },
  },
})
