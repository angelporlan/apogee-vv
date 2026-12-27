import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  workers: 1,
  fullyParallel: false,
  timeout: 75000,
  reporter: 'list',
  expect: { timeout: 10000 },
  forbidOnly: true,
  use: {
    baseURL: `http://127.0.0.1:${process.env.UI_PORT ?? 8080}`,
    browserName: 'chromium',
    viewport: { width: 1440, height: 940 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    permissions: ['clipboard-read', 'clipboard-write'],
  },
})
