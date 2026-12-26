#!/usr/bin/env node
/**
 * Reproducible, zero-dependency Manifest V3 release packager for LibreDive Chrome Extension.
 *
 * Produces:
 *   - apps/chrome-extension/release/libredive-chrome-extension-mv3.zip
 *   - apps/chrome-extension/release/SHA256SUMS.txt
 *
 * Guarantees byte-for-byte determinism across runs by sorting entries in UTF-8
 * lexicographical order, normalizing POSIX separators, and stamping a fixed
 * DOS timestamp (2026-01-01 00:00:00).
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const distDir = path.join(extRoot, 'dist');
const releaseDir = path.join(extRoot, 'release');
const zipFilename = 'libredive-chrome-extension-mv3.zip';
const zipPath = path.join(releaseDir, zipFilename);
const checksumPath = path.join(releaseDir, 'SHA256SUMS.txt');

// Fixed DOS date/time: 2026-01-01 00:00:00 UTC for reproducible archives
// DOS Date = ((2026 - 1980) << 9) | (1 << 5) | 1 = 0x5C21, DOS Time = 0x0000
const FIXED_DOS_TIME = 0x0000;
const FIXED_DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

const EXCLUDED_BASENAMES = new Set(['.DS_Store', 'Thumbs.db', 'CHROMEWEBSTORE.md']);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

async function collectFiles(rootDir, relPrefix = '') {
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const files = [];
  for (const entry of entries) {
    if (EXCLUDED_BASENAMES.has(entry.name) || entry.name.endsWith('.map')) {
      continue;
    }
    const fullPath = path.join(rootDir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      const nested = await collectFiles(fullPath, relPath);
      files.push(...nested);
    } else if (entry.isFile()) {
      files.push({ fullPath, relPath });
    }
  }
  return files;
}

function buildDeterministicZip(entries) {
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;

  for (const { relPath, data } of entries) {
    const nameBuf = Buffer.from(relPath, 'utf8');
    const checksum = crc32(data);
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = deflated.length < data.length;
    const payload = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // general purpose bit flag (UTF-8)
    localHeader.writeUInt16LE(method, 8); // compression method
    localHeader.writeUInt16LE(FIXED_DOS_TIME, 10);
    localHeader.writeUInt16LE(FIXED_DOS_DATE, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, payload);

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE((3 << 8) | 20, 4); // version made by (Unix, 2.0)
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(FIXED_DOS_TIME, 12);
    centralHeader.writeUInt16LE(FIXED_DOS_DATE, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attrs (-rw-r--r--)
    centralHeader.writeUInt32LE(localOffset, 42);

    centralParts.push(centralHeader, nameBuf);
    localOffset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central directory signature
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // central dir start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(localOffset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

async function main() {
  const manifestPath = path.join(distDir, 'manifest.json');
  let manifestRaw;
  try {
    manifestRaw = await fs.readFile(manifestPath, 'utf8');
  } catch {
    throw new Error(
      `Missing ${manifestPath}. Run "node apps/chrome-extension/scripts/build.mjs" first.`,
    );
  }

  const manifest = JSON.parse(manifestRaw);
  if (manifest.manifest_version !== 3) {
    throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
  }

  const fileList = await collectFiles(distDir);
  if (fileList.length === 0) {
    throw new Error(`No files found in ${distDir}`);
  }

  const entries = [];
  for (const file of fileList) {
    const data = await fs.readFile(file.fullPath);
    entries.push({ relPath: file.relPath, data });
  }

  const zipBuffer = buildDeterministicZip(entries);
  const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

  await fs.mkdir(releaseDir, { recursive: true });
  await fs.writeFile(zipPath, zipBuffer);
  await fs.writeFile(checksumPath, `${sha256}  ${zipFilename}\n`, 'utf8');

  console.log(`Packed ${entries.length} files -> ${zipPath} (${zipBuffer.length} bytes)`);
  console.log(`SHA256 (${zipFilename}): ${sha256}`);
  console.log(`Checksums written -> ${checksumPath}`);
}

main().catch((err) => {
  console.error('Extension zip packaging failed:', err);
  process.exit(1);
});
