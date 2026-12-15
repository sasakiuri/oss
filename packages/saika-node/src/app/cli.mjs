// SPDX-License-Identifier: MIT
// @ts-check
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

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

/**
 * Reads the command line of a desk tool that names one action and the string options it takes. Each action lists
 * its options: `name` is required and needs a value, `name?` may be given, and `a|b` requires exactly one of them,
 * with a value. Any other option refuses the line.
 * @param {Record<string, string[]>} actions
 * @param {string} usage The error for an unknown action or options that do not fit it.
 * @param {string} [actionUsage] The error when the line does not name exactly one action.
 * @returns {{ action: string, values: Record<string, string> }}
 */
export function readAction(actions, usage, actionUsage = usage) {
  const names = (/** @type {string[]} */ form) => form.flatMap((option) => option.replace(/\?$/, '').split('|'));
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(names(Object.values(actions).flat()).map((name) => [name, { type: 'string' }])),
  });
  if (positionals.length !== 1) throw new Error(actionUsage);
  const [action] = positionals;
  const form = Object.hasOwn(actions, action) ? actions[action] : null;
  const given = (/** @type {string} */ option) => {
    const present = option.split('|').filter((name) => Object.hasOwn(values, name));
    return present.length === 1 && Boolean(values[present[0]]);
  };
  if (
    !form ||
    !form.every((option) => option.endsWith('?') || given(option)) ||
    !Object.keys(values).every((name) => names(form).includes(name))
  )
    throw new Error(usage);
  return { action, values: /** @type {Record<string, string>} */ (values) };
}
