import { defineConfig, devices } from '@playwright/test'

// Actual forms, synthetic action adapters; no application server, live database or network.
export default defineConfig({
  testDir: './e2e-isolated', testMatch: 'go-live-intake.browser.ts', workers: 1, retries: 0,
  globalTimeout: 180000, reporter: 'line',
  use: { ...devices['Desktop Chrome'], trace: 'off', screenshot: 'off' },
})
