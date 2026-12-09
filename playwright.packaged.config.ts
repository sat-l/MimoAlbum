import { defineConfig } from '@playwright/test'

/** The packaged app (#47): MIMO_PACKAGED_APP=<executable> npx playwright test -c playwright.packaged.config.ts */
export default defineConfig({
  testDir: 'tests/packaged',
  timeout: 180_000,
  retries: 0,
  reporter: 'list',
  use: { trace: 'off', screenshot: 'only-on-failure' }
})
