import { defineConfig } from '@playwright/test';
export default defineConfig({
  outputDir: '../test-results/web-player',
  webServer: {
    command: 'python3 -m http.server 4318 --bind 127.0.0.1 --directory ../dist/apps/web-player/browser',
    url: 'http://127.0.0.1:4318/',
    stderr: 'ignore',
  },
  use: { baseURL: 'http://127.0.0.1:4318/', actionTimeout: 8000 },
});
