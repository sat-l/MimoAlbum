import { defineConfig } from '@playwright/test'

/** Nightly scale test (#9): run with `npx playwright test -c playwright.scale.config.ts`. Not part of normal CI. */
export default defineConfig({
  testDir: 'tests/scale',
  timeout: 90 * 60_000,
  retries: 0,
  reporter: 'list',
  use: { trace: 'off', screenshot: 'only-on-failure' }
})
