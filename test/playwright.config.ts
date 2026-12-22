import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  // One server and one database are shared by every test, so nothing may run in parallel.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  forbidOnly: true,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    // Deliberately no default: the tests wipe the database of whatever server this points to.
    baseURL: process.env.BASE_URL,
    browserName: 'chromium',
    viewport: { width: 1600, height: 1000 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
