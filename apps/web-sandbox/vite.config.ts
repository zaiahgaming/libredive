import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: '@libredive/overlay-ui/styles/skydive.css',
        replacement: path.resolve(__dirname, '../../packages/overlay-ui/src/styles/skydive.css'),
      },
      {
        find: '@libredive/shared',
        replacement: path.resolve(__dirname, '../../packages/shared/src/index.ts'),
      },
      {
        find: '@libredive/overlay-ui',
        replacement: path.resolve(__dirname, '../../packages/overlay-ui/src/index.ts'),
      },
      {
        find: '@libredive/providers',
        replacement: path.resolve(__dirname, '../../packages/providers/src/index.ts'),
      },
      {
        find: '@libredive/audio',
        replacement: path.resolve(__dirname, '../../packages/audio/src/index.ts'),
      },
    ],
  },
});
