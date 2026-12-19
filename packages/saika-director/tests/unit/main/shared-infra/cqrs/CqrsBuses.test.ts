// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';

import { CommandBus, defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import {
  CommandLoggingMiddleware,
  QueryLoggingMiddleware,
} from '@/main/shared-infra/cqrs/middleware/LoggingMiddleware';
import { defineQuery, QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import { Logger } from '@/shared/logging';

describe('CQRS buses', () => {
  it.each([
    ['Command', new CommandLoggingMiddleware()],
    ['Query', new QueryLoggingMiddleware()],
  ] as const)('logs a failed %s without copying the request or error to diagnostics', async (kind, middleware) => {
    const error = new Error('Private case reference');
    const output = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    try {
      await expect(
        middleware.execute('Review', { statement: 'Private filing' }, async () => {
          throw error;
        }),
      ).rejects.toBe(error);
      expect(output.mock.calls).toEqual([[`[${kind}:Review] failed`]]);
    } finally {
      output.mockRestore();
    }
  });

  it('rejects a second command handler and keeps the first', async () => {
    const bus = new CommandBus();
    const token = defineCommand<number, string>('Example');
    bus.register(token, async (value) => `first ${value}`);
    expect(() => bus.register(token, async (value) => `second ${value}`)).toThrow(
      'CommandBus: duplicate command handler registration: "Example"',
    );
    await expect(bus.execute(token, 1)).resolves.toBe('first 1');
  });

  it('rejects a second query handler and keeps the first', async () => {
    const bus = new QueryBus();
    const token = defineQuery<number, string>('Example');
    bus.register(token, async (value) => `first ${value}`);
    expect(() => bus.register(token, async (value) => `second ${value}`)).toThrow(
      'QueryBus: duplicate query handler registration: "Example"',
    );
    await expect(bus.execute(token, 1)).resolves.toBe('first 1');
  });

  it('dispatches by name and unwinds middleware in registration order', async () => {
    const bus = new QueryBus();
    const events: string[] = [];
    for (const label of ['first', 'second']) {
      bus.use({
        async execute(name, _input, next) {
          events.push(label + ' ' + name);
          const answer = await next();
          events.push(label + ' done');
          return answer;
        },
      });
    }
    bus.register(defineQuery<number, number>('Read'), async (value) => {
      events.push('read');
      return value + 1;
    });
    await expect(bus.execute(defineQuery<number, number>('Read'), 1)).resolves.toBe(2);
    expect(events).toEqual(['first Read', 'second Read', 'read', 'second done', 'first done']);
    await expect(bus.execute(defineQuery<void, void>('Missing'), undefined)).rejects.toThrow(
      'No handler registered for query: Missing',
    );
    await expect(new CommandBus().execute(defineCommand<void>('Missing'), undefined)).rejects.toThrow(
      'No handler registered for command: Missing',
    );
  });

  it('allows a command and a query to share a name', async () => {
    const commands = new CommandBus();
    const queries = new QueryBus();
    commands.register(defineCommand<void, string>('Shared'), async () => 'command');
    queries.register(defineQuery<void, string>('Shared'), async () => 'query');
    await expect(commands.execute(defineCommand<void, string>('Shared'), undefined)).resolves.toBe('command');
    await expect(queries.execute(defineQuery<void, string>('Shared'), undefined)).resolves.toBe('query');
  });
});
