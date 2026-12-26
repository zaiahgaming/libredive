import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, '../..');

export default defineConfig({
  resolve: {
    alias: {
      '@libredive/shared': path.resolve(workspaceRoot, 'packages/shared/src/index.ts'),
      '@libredive/overlay-ui': path.resolve(workspaceRoot, 'packages/overlay-ui/src/index.ts'),
      '@libredive/audio': path.resolve(workspaceRoot, 'packages/audio/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
  },
});
