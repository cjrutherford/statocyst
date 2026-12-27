import { resolve } from "node:path";
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { "@statocyst/contracts": resolve(import.meta.dirname, "../contracts/src/index.ts") } },
  test: {
    name: 'jellyfin-client',
    root: import.meta.dirname,
    globals: false,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
    testTimeout: 30_000,
  },
});
