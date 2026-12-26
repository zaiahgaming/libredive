import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: [
      {
        find: '@libredive/overlay-ui/styles/skydive.css',
        replacement: path.resolve(__dirname, 'packages/overlay-ui/src/styles/skydive.css'),
      },
      {
        find: '@libredive/core/wired-daemon',
        replacement: path.resolve(__dirname, 'packages/core/src/wired-daemon.ts'),
      },
      {
        find: '@libredive/mcp-tools/demo-server',
        replacement: path.resolve(__dirname, 'packages/mcp-tools/src/demo-mcp-server.ts'),
      },
      {
        find: '@libredive/browser-bridge/dom-extractor',
        replacement: path.resolve(__dirname, 'packages/browser-bridge/src/dom-extractor.ts'),
      },
      {
        find: '@libredive/browser-bridge/dom-executor',
        replacement: path.resolve(__dirname, 'packages/browser-bridge/src/dom-executor.ts'),
      },
      {
        find: '@libredive/browser-bridge/bridge-protocol',
        replacement: path.resolve(__dirname, 'packages/browser-bridge/src/bridge-protocol.ts'),
      },
      {
        find: '@libredive/shared',
        replacement: path.resolve(__dirname, 'packages/shared/src/index.ts'),
      },
      {
        find: '@libredive/providers',
        replacement: path.resolve(__dirname, 'packages/providers/src/index.ts'),
      },
      {
        find: '@libredive/driver',
        replacement: path.resolve(__dirname, 'packages/driver/src/index.ts'),
      },
      {
        find: '@libredive/mcp-tools',
        replacement: path.resolve(__dirname, 'packages/mcp-tools/src/index.ts'),
      },
      {
        find: '@libredive/audio',
        replacement: path.resolve(__dirname, 'packages/audio/src/index.ts'),
      },
      {
        find: '@libredive/browser-bridge',
        replacement: path.resolve(__dirname, 'packages/browser-bridge/src/index.ts'),
      },
      {
        find: '@libredive/benchmark',
        replacement: path.resolve(__dirname, 'packages/benchmark/src/index.ts'),
      },
      {
        find: '@libredive/cli',
        replacement: path.resolve(__dirname, 'packages/cli/src/index.ts'),
      },
      {
        find: '@libredive/core',
        replacement: path.resolve(__dirname, 'packages/core/src/index.ts'),
      },
      {
        find: '@libredive/overlay-ui',
        replacement: path.resolve(__dirname, 'packages/overlay-ui/src/index.ts'),
      },
    ],
  },
  test: {
    globals: true,
    environment: 'node',
    include: [
      'packages/*/test/**/*.test.{ts,tsx}',
      'packages/*/src/**/*.test.{ts,tsx}',
      'apps/*/test/**/*.test.{ts,tsx}',
      'apps/*/src/**/*.test.{ts,tsx}',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
