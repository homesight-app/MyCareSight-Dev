import { defineConfig, devices } from '@playwright/test'

// Actual React components with synthetic actions; all requests intercepted.
export default defineConfig({
  testDir: './e2e-isolated', testMatch: 'capability-enforcement.browser.ts', workers: 1, retries: 0,
  globalTimeout: 120000, reporter: 'line',
  use: { ...devices['Desktop Chrome'], trace: 'off', screenshot: 'off' },
})
