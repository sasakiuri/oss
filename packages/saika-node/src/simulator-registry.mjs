// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { runCli } from './app/cli.mjs';
import { readLocalRecord } from './client/office-client.mjs';
import { operateSimulatorRegistry } from './records/personal/simulator-registry.mjs';

runCli(import.meta.main, async () => {
  const [action, dir, arg] = process.argv.slice(2);
  if (!dir || !['inspect', 'query', 'submit', 'receive'].includes(action))
    throw new Error(
      'Use inspect DIRECTORY, query DIRECTORY ID, submit DIRECTORY COMMAND.json or receive DIRECTORY RECEIPT.json.',
    );
  const input = ['submit', 'receive'].includes(action) ? await readLocalRecord(arg) : arg;
  console.log(JSON.stringify(operateSimulatorRegistry(dir, action, input)));
});
