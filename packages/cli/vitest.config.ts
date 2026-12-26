import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  root: __dirname,
  resolve: {
    alias: [
      {
        find: '@libredive/core/wired-daemon',
        replacement: path.resolve(__dirname, '../core/src/wired-daemon.ts'),
      },
      {
        find: '@libredive/mcp-tools/demo-server',
        replacement: path.resolve(__dirname, '../mcp-tools/src/demo-mcp-server.ts'),
      },
      {
        find: '@libredive/browser-bridge/dom-extractor',
        replacement: path.resolve(__dirname, '../browser-bridge/src/dom-extractor.ts'),
      },
      {
        find: '@libredive/shared',
        replacement: path.resolve(__dirname, '../shared/src/index.ts'),
      },
      {
        find: '@libredive/providers',
        replacement: path.resolve(__dirname, '../providers/src/index.ts'),
      },
      {
        find: '@libredive/driver',
        replacement: path.resolve(__dirname, '../driver/src/index.ts'),
      },
      {
        find: '@libredive/mcp-tools',
        replacement: path.resolve(__dirname, '../mcp-tools/src/index.ts'),
      },
      {
        find: '@libredive/audio',
        replacement: path.resolve(__dirname, '../audio/src/index.ts'),
      },
      {
        find: '@libredive/browser-bridge',
        replacement: path.resolve(__dirname, '../browser-bridge/src/index.ts'),
      },
      {
        find: '@libredive/core',
        replacement: path.resolve(__dirname, '../core/src/index.ts'),
      },
      {
        find: '@libredive/cli',
        replacement: path.resolve(__dirname, './src/index.ts'),
      },
    ],
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
