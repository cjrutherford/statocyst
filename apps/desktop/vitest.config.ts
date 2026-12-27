import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@statocyst/playback-core': resolve(import.meta.dirname, '../../libs/playback-core/src/index.ts'),
      '@statocyst/podcast-core': resolve(import.meta.dirname, '../../libs/podcast-core/src/index.ts'),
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
