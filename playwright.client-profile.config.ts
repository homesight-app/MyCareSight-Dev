import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './e2e-isolated',
  testMatch: 'client-profile.browser.ts',
  workers: 1,
  retries: 0,
  globalTimeout: 120000,
  reporter: 'line',
  use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, trace: 'off', screenshot: 'off' },
})
