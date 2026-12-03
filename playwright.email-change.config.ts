import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './e2e-isolated',
  testMatch: 'email-change.browser.ts',
  workers: 1,
  retries: 0,
  globalTimeout: 180000,
  reporter: 'line',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 1000 },
    trace: 'off',
    screenshot: 'off',
  },
})
