// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { testDirectory } from './support/work-dir.mjs';

const src = new URL('../src/', import.meta.url);
const tools = ['', 'venue-sync/'].flatMap((dir) =>
  readdirSync(new URL(dir, src))
    .filter((name) => name.endsWith('.mjs'))
    .map((name) => dir + name)
    .filter((name) => readFileSync(new URL(name, src), 'utf8').includes('\nrunCli(import.meta.main,')),
);

for (const command of ['retire-writer.mjs', 'recovery-drill.mjs']) {
  test(`a linked command directory still runs ${command} and reports invalid arguments`, async (t) => {
    const entry = join(testDirectory(t, 'cli-link'), 'current');
    symlinkSync(fileURLToPath(src), entry, 'junction');
    const { code, stderr } = await stderrOf(pathToFileURL(join(entry, command)).href, []);
    assert.equal(code, 1);
    assert.ok(stderr.startsWith('Usage: ' + command + ' '), stderr);
  });
}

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

// The desks that name an action and the options it takes: each action's forms (a trailing `?` marks an
// optional option) and the usage line printed for anything else.
const actionDesks = {
  'receipt-coverage-desk.mjs': {
    usage:
      'Use --registrar FILE with inputs --scope FILE, confirm --command FILE, or review --coverage ID. For candidate use --preparer FILE with --scope-id ID or --command FILE.',
    actions: {
      inputs: [['registrar', 'scope']],
      confirm: [['registrar', 'command']],
      review: [['registrar', 'coverage']],
      candidate: [
        ['preparer', 'scope-id'],
        ['preparer', 'command'],
      ],
    },
  },
  'result-candidate-desk.mjs': {
    usage:
      'Use --enrollment FILE with input/create/cancel/approve/issue/post/certify --command FILE, review --job ID, queue --job ID [--format text|json], inspect --candidate ID, export --candidate ID --output FILE, published-export --publication ID --output FILE, attach-posting --scope FILE --command FILE --file ORIGINAL, or attach --scope FILE --command FILE --statement FILE --file ORIGINAL.',
    actions: {
      attach: [['enrollment', 'scope', 'command', 'statement', 'file']],
      'attach-posting': [['enrollment', 'scope', 'command', 'file']],
      inspect: [['enrollment', 'candidate']],
      approve: [['enrollment', 'command']],
      certify: [['enrollment', 'command']],
      issue: [['enrollment', 'command']],
      post: [['enrollment', 'command']],
      'published-export': [['enrollment', 'publication', 'output']],
      input: [['enrollment', 'command']],
      create: [['enrollment', 'command']],
      review: [['enrollment', 'job']],
      queue: [['enrollment', 'job', 'format?']],
      cancel: [['enrollment', 'command']],
      export: [['enrollment', 'candidate', 'output']],
    },
  },
  'schedule-desk.mjs': {
    actionUsage: 'Choose attach, file, show, collection or hall-return.',
    usage:
      'Use attach with --enrollment, --command and --file, file with --enrollment and --command, show with --enrollment and --proposal, collection with --enrollment and --run, or hall-return with --enrollment, --decision and --effect.',
    actions: {
      attach: [['enrollment', 'command', 'file']],
      file: [['enrollment', 'command']],
      show: [['enrollment', 'proposal']],
      collection: [['enrollment', 'run']],
      'hall-return': [['enrollment', 'decision', 'effect']],
    },
  },
  'venue-results-desk.mjs': {
    usage:
      'Use --enrollment FILE with attach-source --scope FILE --command FILE --file ORIGINAL, attach-source-index --scope FILE --command FILE --file INDEX, import-source --command FILE, input-status --job ID, withdraw-input --command FILE, status --scope-id ID, compare-entry --submission ID --entry ID, entry-order --decision ID --entry ID, attach --scope FILE --command FILE --file ORIGINAL, submit --command FILE, forward --owner-enrollment FILE --command FILE or candidate-sources --command FILE.',
    actions: {
      status: [['enrollment', 'scope-id']],
      'attach-source': [['enrollment', 'scope', 'command', 'file']],
      'attach-source-index': [['enrollment', 'scope', 'command', 'file']],
      'import-source': [['enrollment', 'command']],
      'withdraw-input': [['enrollment', 'command']],
      'input-status': [['enrollment', 'job']],
      'compare-entry': [['enrollment', 'submission', 'entry']],
      'entry-order': [['enrollment', 'entry', 'decision']],
      attach: [['enrollment', 'scope', 'command', 'file']],
      submit: [['enrollment', 'command']],
      forward: [['enrollment', 'owner-enrollment', 'command']],
      'candidate-sources': [['enrollment', 'command']],
    },
  },
};

/**
 * @param {string} tool
 * @param {string[]} args
 */
async function stderrOf(tool, args) {
  const child = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL(tool, src)), ...args], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const [code] = await once(child, 'exit');
  return { code, stderr: stderr.trim() };
}

test('an action desk takes exactly the options of one form of the named action', async () => {
  /** @type {[string, string[], string | null][]} */
  const cases = [];
  for (const [tool, { usage, actionUsage = usage, actions }] of Object.entries(actionDesks)) {
    const names = [...new Set(Object.values(actions).flat(2))].map((name) => name.replace('?', ''));
    /**
     * @param {string[]} options
     * @param {(name: string) => string} [value]
     */
    const line = (options, value = (name) => (name === 'format' ? 'json' : 'missing.json')) =>
      options.flatMap((name) => ['--' + name, value(name)]);
    const [first] = Object.values(actions)[0];
    cases.push(
      [tool, [], actionUsage],
      [tool, ['unknown', ...line(first)], usage],
      [tool, ['toString', ...line(first)], usage],
      [tool, ['inputs', 'attach', ...line(first)], actionUsage],
      [tool, [Object.keys(actions)[0], ...line(first, () => '')], usage],
    );
    for (const [action, forms] of Object.entries(actions)) {
      for (const form of forms) {
        const required = form.filter((name) => !name.endsWith('?'));
        const all = form.map((name) => name.replace('?', ''));
        // Accepted lines reach the enrollment file, which does not exist.
        cases.push([tool, [action, ...line(all)], null]);
        if (all.length !== required.length) cases.push([tool, [action, ...line(required)], null]);
        cases.push([tool, [action, ...line(required.slice(1))], usage]);
        cases.push([tool, [action, ...line(required.slice(0, -1))], usage]);
      }
      const extra = names.find((name) => forms.every((form) => !form.some((n) => n.replace('?', '') === name)));
      if (extra) cases.push([tool, [action, ...line([...forms[0].map((n) => n.replace('?', '')), extra])], usage]);
    }
  }
  const coverage = actionDesks['receipt-coverage-desk.mjs'].usage;
  cases.push(
    ['receipt-coverage-desk.mjs', ['candidate', ...['--preparer', 'p', '--scope-id', 's', '--command', 'c']], coverage],
    ['receipt-coverage-desk.mjs', ['candidate', ...['--preparer', 'p', '--command', '', '--scope-id', 's']], coverage],
  );
  const candidate = actionDesks['result-candidate-desk.mjs'].usage;
  cases.push(
    ['result-candidate-desk.mjs', ['queue', '--enrollment', 'e', '--job', 'j', '--format', 'text'], null],
    ['result-candidate-desk.mjs', ['queue', '--enrollment', 'e', '--job', 'j', '--format', 'xml'], candidate],
    ['result-candidate-desk.mjs', ['queue', '--enrollment', 'e', '--job', 'j', '--format', ''], candidate],
    ['result-candidate-desk.mjs', ['review', '--enrollment', 'e', '--job', 'j', '--format', 'text'], candidate],
  );
  for (let i = 0; i < cases.length; i += 16) {
    await Promise.all(
      cases.slice(i, i + 16).map(async ([tool, args, usage]) => {
        const { code, stderr } = await stderrOf(tool, args);
        const label = tool + ' ' + args.join(' ');
        assert.equal(code, 1, label);
        if (usage === null) assert.match(stderr, /^ENOENT: no such file or directory, open '/, label);
        else assert.equal(stderr, usage, label);
      }),
    );
  }
});
