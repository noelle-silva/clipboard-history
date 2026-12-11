import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.property.test.{ts,tsx}'],
    exclude: ['scripts/tests/**', '.dev-tools/**', 'node_modules/**', 'dist/**', 'dist-app/**'],
  },
})
