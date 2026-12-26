#!/usr/bin/env node
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(extRoot, '..', '..');
const distDir = path.join(extRoot, 'dist');
const distIconsDir = path.join(distDir, 'icons');

const workspaceAliasPlugin = {
  name: 'libredive-workspace-alias',
  setup(buildApi) {
    buildApi.onResolve({ filter: /^@libredive\/shared$/ }, () => ({
      path: path.join(repoRoot, 'packages/shared/src/index.ts'),
    }));
    buildApi.onResolve({ filter: /^@libredive\/browser-bridge$/ }, () => ({
      path: path.join(repoRoot, 'packages/browser-bridge/src/index.ts'),
    }));
  },
};

async function main() {
  await fs.rm(distDir, { recursive: true, force: true });
  await fs.mkdir(distIconsDir, { recursive: true });

  const common = {
    bundle: true,
    minify: false,
    sourcemap: false,
    target: ['chrome120'],
    platform: 'browser',
    plugins: [workspaceAliasPlugin],
    logLevel: 'info',
  };

  // Bundle MV3 service worker (ES module matching manifest background.type = "module")
  await build({
    ...common,
    entryPoints: [path.join(extRoot, 'src/background.ts')],
    outfile: path.join(distDir, 'background.js'),
    format: 'esm',
  });

  // Bundle content script (IIFE for classic content script injection)
  await build({
    ...common,
    entryPoints: [path.join(extRoot, 'src/content.ts')],
    outfile: path.join(distDir, 'content.js'),
    format: 'iife',
  });

  // Bundle popup script (IIFE)
  await build({
    ...common,
    entryPoints: [path.join(extRoot, 'src/popup.ts')],
    outfile: path.join(distDir, 'popup.js'),
    format: 'iife',
  });

  // Copy static extension assets
  await fs.copyFile(path.join(extRoot, 'manifest.json'), path.join(distDir, 'manifest.json'));
  await fs.copyFile(path.join(extRoot, 'popup.html'), path.join(distDir, 'popup.html'));
  await fs.copyFile(path.join(extRoot, 'popup.css'), path.join(distDir, 'popup.css'));

  for (const size of [16, 48, 128]) {
    const file = `icon-${size}.png`;
    await fs.copyFile(path.join(extRoot, 'icons', file), path.join(distIconsDir, file));
  }

  console.log(`Built LibreDive Chrome Extension MV3 -> ${distDir}`);
}

main().catch((err) => {
  console.error('Extension build failed:', err);
  process.exit(1);
});
