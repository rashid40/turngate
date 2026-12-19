import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['__tests__/**/*.test.ts'],
    coverage: {
      include: ['src/**'],
      exclude: ['src/main.ts'],
      thresholds: { lines: 90, functions: 90, branches: 85 },
    },
  },
})
