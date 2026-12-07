import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@statocyst/contracts': resolve(import.meta.dirname, '../../libs/contracts/src/index.ts'),
      '@statocyst/jellyfin-client': resolve(import.meta.dirname, '../../libs/jellyfin-client/src/index.ts'),
    },
  },
  test: {
    name: 'desktop',
    root: import.meta.dirname,
    globals: false,
    environment: 'node',
    include: ['src/**/*.spec.ts'],
  },
});
