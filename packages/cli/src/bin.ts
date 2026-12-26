#!/usr/bin/env node
import { createDefaultCliIo, runCli } from './commands.js';

runCli(process.argv.slice(2), createDefaultCliIo())
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Fatal error: ${message}\n`);
    process.exitCode = 1;
  });
