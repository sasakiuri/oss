// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const src = new URL('../src/', import.meta.url);
const tools = ['', 'venue-sync/'].flatMap((dir) =>
  readdirSync(new URL(dir, src))
    .filter((name) => name.endsWith('.mjs'))
    .map((name) => dir + name)
    .filter((name) => readFileSync(new URL(name, src), 'utf8').includes('\nrunCli(import.meta.url,')),
);

test('every command-line tool reports an incomplete command line as a message without a stack trace', async () => {
  // Operators start these 26 tools by path (README); runCli gives them one failure convention.
  assert.equal(tools.length, 26);
  await Promise.all(
    tools.map(async (tool) => {
      const child = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL(tool, src))], {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
      const [code] = await once(child, 'exit');
      assert.equal(code, 1, tool);
      assert.equal(stderr.trim().split('\n').length, 1, `${tool}: ${stderr}`);
      assert.doesNotMatch(stderr, /^\s+at /m, tool);
    }),
  );
});
