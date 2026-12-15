// SPDX-License-Identifier: MIT
// @ts-check
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Runs a command-line tool's `main` when its module is the process entry point (`node src/TOOL.mjs ...`), and
 * does nothing when the module is imported as a library. A failure prints its message to stderr and sets exit
 * code 1. `main` may set another exit code itself, such as 2 for a result that needs review.
 * @param {string} moduleUrl The tool's `import.meta.url`.
 * @param {() => unknown} main
 */
export async function runCli(moduleUrl, main) {
  if (!process.argv[1] || resolve(process.argv[1]) !== fileURLToPath(moduleUrl)) return;
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
