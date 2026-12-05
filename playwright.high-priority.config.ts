import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir: './e2e-isolated',
  testMatch: 'high-priority.browser.ts',
  workers: 1,
  retries: 0,
  globalTimeout: 180000,
  reporter: 'line',
  use: { ...devices['Desktop Chrome'], trace: 'off', screenshot: 'off' },
})
