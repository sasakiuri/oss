// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';

import { CommandBus, defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import { defineQuery, QueryBus } from '@/main/shared-infra/cqrs/QueryBus';

it('keeps independent registrations and middleware arguments when a query and a command share a name', async () => {
  const commands = new CommandBus();
  const queries = new QueryBus();
  const command = defineCommand<number, string>('Session', { changesRun: true });
  const query = defineQuery<number, string>('Session');
  commands.register(command, async (value) => `write ${value}`);
  queries.register(query, async (value) => `read ${value}`);

  const commandCall = vi.fn();
  const queryCall = vi.fn();
  commands.use({
    execute(...args) {
      commandCall(...args);
      return args[2]();
    },
  });
  queries.use({
    execute(...args) {
      queryCall(...args);
      return args[2]();
    },
  });

  const alias = defineCommand<number, string>('Session', { changesRun: false });
  await expect(commands.execute(alias, 1)).resolves.toBe('write 1');
  await expect(queries.execute(query, 2)).resolves.toBe('read 2');
  expect(commandCall).toHaveBeenCalledExactlyOnceWith('Session', 1, expect.any(Function), command);
  expect(commandCall.mock.calls[0]![3]).toBe(command);
  expect(queryCall).toHaveBeenCalledExactlyOnceWith('Session', 2, expect.any(Function));
});

it('does not apply middleware added during execution to the current dispatch', async () => {
  const queries = new QueryBus();
  const query = defineQuery<void, string>('Read');
  const calls: string[] = [];
  queries.use({
    execute(_name, _input, next) {
      calls.push('outer');
      queries.use({
        execute(_laterName, _laterInput, laterNext) {
          calls.push('later');
          return laterNext();
        },
      });
      return next();
    },
  });
  queries.register(query, async () => {
    calls.push('handler');
    return 'result';
  });
  await expect(queries.execute(query, undefined)).resolves.toBe('result');
  await expect(queries.execute(query, undefined)).resolves.toBe('result');
  expect(calls).toEqual(['outer', 'handler', 'outer', 'later', 'handler']);
});
