import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(__dirname, '../..');

export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      {
        find: '@libredive/overlay-ui/styles/skydive.css',
        replacement: path.resolve(workspaceRoot, 'packages/overlay-ui/src/styles/skydive.css'),
      },
      {
        find: /^@libredive\/overlay-ui$/,
        replacement: path.resolve(workspaceRoot, 'packages/overlay-ui/src/index.ts'),
      },
      {
        find: /^@libredive\/audio$/,
        replacement: path.resolve(workspaceRoot, 'packages/audio/src/index.ts'),
      },
      {
        find: /^@libredive\/shared$/,
        replacement: path.resolve(workspaceRoot, 'packages/shared/src/index.ts'),
      },
    ],
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
    target: 'esnext',
    rollupOptions: {
      input: {
        overlay: path.resolve(__dirname, 'src/renderer/overlay.html'),
        pill: path.resolve(__dirname, 'src/renderer/pill.html'),
        confirm: path.resolve(__dirname, 'src/renderer/confirm.html'),
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
  },
});
