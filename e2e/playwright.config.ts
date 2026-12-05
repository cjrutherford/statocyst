import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: resolve(__dirname, '..', 'test-results/playwright-report'), open: 'never' }],
  ],
  outputDir: resolve(__dirname, '..', 'test-results/playwright-output'),
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
