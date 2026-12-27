// SPDX-License-Identifier: Apache-2.0
import { command, CommandResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { app } from 'electron';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';

import { DomainError } from '@/main/shared-infra/errors/DomainError';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { IpcRouter, type LaneHandlers } from '@/main/shared-infra/ipc/IpcRouter';
import { settingsContract, type AppSettingsDto } from '@/shared/ipc/contracts';

// ---------- hoisted mocks (vi.mock factories are hoisted, so use vi.hoisted) ----------

const { mockHandle, mockLogger } = vi.hoisted(() => ({
  mockHandle: vi.fn(),
  mockLogger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('electron', () => ({
  ipcMain: { handle: mockHandle },
  app: { isPackaged: false },
}));

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => mockLogger,
}));

// ---------- test contracts ----------

const testCommandContract = defineContract('test', {
  doSomething: command(z.object({ name: z.string() }), CommandResponseSchema),
  doVoid: command(CommandResponseSchema),
});

const testQueryContract = defineContract('testQuery', {
  getData: query(z.object({ id: z.string() }), queryResponseSchema(z.object({ value: z.number() }))),
  getAll: query(queryResponseSchema(z.array(z.string()))),
});

// ---------- helpers ----------

/**
 * Extract the registered ipcMain.handle callback for a given channel.
 */
function getRegisteredHandler(channel: string): (event: unknown, payload: unknown) => Promise<unknown> {
  const call = mockHandle.mock.calls.find((c: unknown[]) => c[0] === channel);
  if (!call) {
    throw new Error(`No handler registered for channel "${channel}"`);
  }
  return call[1] as (event: unknown, payload: unknown) => Promise<unknown>;
}

// ---------- tests ----------

describe('IpcRouter', () => {
  let router: IpcRouter;

  beforeEach(() => {
    vi.clearAllMocks();
    router = new IpcRouter(() => true);
  });

  it('returns a denial when the calling window disappears during authorization', async () => {
    const restricted = new IpcRouter(() => {
      throw new Error('Window closed while reading print context');
    });
    const handler = vi.fn();
    restricted.register(testQueryContract, { getData: handler, getAll: handler });
    await expect(getRegisteredHandler('testQuery:getAll')({}, undefined)).resolves.toStrictEqual({
      success: false,
      data: null,
      error: { code: 'IPC_FORBIDDEN', message: 'This window cannot perform this operation.' },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('denies unauthorized callers before dispatch or payload validation, including void commands', async () => {
    const authorize = vi.fn(() => false);
    const restricted = new IpcRouter(authorize);
    const handler = vi.fn();
    restricted.register(testCommandContract, { doSomething: handler, doVoid: handler });
    restricted.register(testQueryContract, { getData: handler, getAll: handler });
    const sender = {};
    for (const channel of ['test:doSomething', 'test:doVoid', 'testQuery:getData', 'testQuery:getAll']) {
      const response = await getRegisteredHandler(channel)(sender, null);
      expect(authorize).toHaveBeenCalledWith(sender, channel, null);
      expect(response).toMatchObject({ success: false, error: { code: 'IPC_FORBIDDEN' } });
    }
    expect(handler).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  // ============================
  // register()
  // ============================
  describe('register()', () => {
    it('registers command/query handlers with ipcMain.handle', () => {
      router.register(testCommandContract, {
        doSomething: vi.fn().mockResolvedValue(undefined),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      expect(mockHandle).toHaveBeenCalledTimes(2);
      expect(mockHandle).toHaveBeenCalledWith('test:doSomething', expect.any(Function));
      expect(mockHandle).toHaveBeenCalledWith('test:doVoid', expect.any(Function));
    });

    it('registers a query contract with ipcMain.handle', () => {
      router.register(testQueryContract, {
        getData: vi.fn().mockResolvedValue({ value: 42 }),
        getAll: vi.fn().mockResolvedValue(['a', 'b']),
      });

      expect(mockHandle).toHaveBeenCalledTimes(2);
      expect(mockHandle).toHaveBeenCalledWith('testQuery:getData', expect.any(Function));
      expect(mockHandle).toHaveBeenCalledWith('testQuery:getAll', expect.any(Function));
    });
  });

  // ============================
  // IPC_HANDLER_MISSING
  // ============================
  describe('IPC_HANDLER_MISSING', () => {
    it('throws an IPC_HANDLER_MISSING error when a handler is missing', () => {
      expect(() => {
        router.register(testCommandContract, {
          doSomething: vi.fn().mockResolvedValue(undefined),
          // doVoid is missing
        } as any);
      }).toThrow(/IPC handler is missing/);
      expect(mockHandle).not.toHaveBeenCalled();
      router.register(testCommandContract, { doSomething: vi.fn(), doVoid: vi.fn() });
      expect(mockHandle).toHaveBeenCalledTimes(2);
    });
  });

  // ============================
  // IPC_DUPLICATE_CHANNEL
  // ============================
  describe('IPC_DUPLICATE_CHANNEL', () => {
    it('throws an IPC_DUPLICATE_CHANNEL error when registering the same channel twice', () => {
      router.register(testCommandContract, {
        doSomething: vi.fn().mockResolvedValue(undefined),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      expect(() => {
        router.register(testCommandContract, {
          doSomething: vi.fn().mockResolvedValue(undefined),
          doVoid: vi.fn().mockResolvedValue(undefined),
        });
      }).toThrow(/IPC duplicate channel registration/);
    });
  });

  // ============================
  // registeredChannels persistent state
  // ============================
  describe('registeredChannels persistent state', () => {
    it('retains all channels when multiple contracts are registered', () => {
      router.register(testCommandContract, {
        doSomething: vi.fn().mockResolvedValue(undefined),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      router.register(testQueryContract, {
        getData: vi.fn().mockResolvedValue({ value: 42 }),
        getAll: vi.fn().mockResolvedValue(['a']),
      });

      // 4 channels total registered
      expect(mockHandle).toHaveBeenCalledTimes(4);

      // Attempting to re-register any channel from either contract should throw
      expect(() => {
        const overlapping = defineContract('test', {
          doSomething: command(z.object({ name: z.string() }), CommandResponseSchema),
        });
        router.register(overlapping, {
          doSomething: vi.fn().mockResolvedValue(undefined),
        });
      }).toThrow(/IPC duplicate channel registration/);
    });
  });

  // ============================
  // Zod validation failure
  // ============================
  describe('Zod validation failure', () => {
    it('command validation failure returns { success: false, error: VALIDATION_ERROR }', async () => {
      router.register(testCommandContract, {
        doSomething: vi.fn().mockResolvedValue(undefined),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      const handler = getRegisteredHandler('test:doSomething');
      const result = await handler({}, { name: 123 }); // name should be string

      expect(result).toEqual(
        expect.objectContaining({
          success: false,
          error: expect.objectContaining({
            code: 'VALIDATION_ERROR',
            message: expect.stringContaining('Invalid IPC payload'),
          }),
        }),
      );
    });

    it('query validation failure returns { success: false, data: null, error: VALIDATION_ERROR }', async () => {
      router.register(testQueryContract, {
        getData: vi.fn().mockResolvedValue({ value: 42 }),
        getAll: vi.fn().mockResolvedValue([]),
      });

      const handler = getRegisteredHandler('testQuery:getData');
      const result = await handler({}, { id: 999 }); // id should be string

      expect(result).toEqual({
        success: false,
        data: null,
        error: expect.objectContaining({
          code: 'VALIDATION_ERROR',
          message: expect.stringContaining('Invalid IPC payload'),
        }),
      });
    });

    it('outputs a warn log on validation failure', async () => {
      router.register(testCommandContract, {
        doSomething: vi.fn().mockResolvedValue(undefined),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      const handler = getRegisteredHandler('test:doSomething');
      await handler({}, { name: 123 });

      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Validation failed'),
        expect.anything(),
        expect.objectContaining({
          operation: 'doSomething',
        }),
      );
    });
  });

  // ============================
  // wrapCommand success
  // ============================
  describe('wrapCommand success', () => {
    it('handler success returns { success: true, data: result }', async () => {
      router.register(testCommandContract, {
        doSomething: vi.fn().mockResolvedValue('ok'),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      const handler = getRegisteredHandler('test:doSomething');
      const result = await handler({}, { name: 'test' });

      expect(result).toEqual({ success: true, data: 'ok' });
    });

    it('passes validated data to the handler', async () => {
      const mockHandler = vi.fn().mockResolvedValue(undefined);

      router.register(testCommandContract, {
        doSomething: mockHandler,
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      const handler = getRegisteredHandler('test:doSomething');
      await handler({}, { name: 'hello' });

      expect(mockHandler).toHaveBeenCalledWith({ name: 'hello' }, expect.anything());
    });
  });

  // ============================
  // wrapQuery success
  // ============================
  describe('wrapQuery success', () => {
    it('query success returns { success: true, data: result }', async () => {
      router.register(testQueryContract, {
        getData: vi.fn().mockResolvedValue({ value: 42 }),
        getAll: vi.fn().mockResolvedValue(['a', 'b']),
      });

      const handler = getRegisteredHandler('testQuery:getData');
      const result = await handler({}, { id: 'abc' });

      expect(result).toEqual({ success: true, data: { value: 42 } });
    });
  });

  // ============================
  // handler throw — error wrapping
  // ============================
  describe('handler throw — error wrapping', () => {
    it('command handler throw returns { success: false, error: ... }', async () => {
      router.register(testCommandContract, {
        doSomething: vi.fn().mockRejectedValue(new Error('Command failed')),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      const handler = getRegisteredHandler('test:doSomething');
      const result = await handler({}, { name: 'test' });

      expect(result).toEqual(
        expect.objectContaining({
          success: false,
          error: expect.objectContaining({
            code: 'UNKNOWN_ERROR',
            message: 'Command failed',
          }),
        }),
      );
    });

    it('query handler throw returns { success: false, data: null, error: ... }', async () => {
      router.register(testQueryContract, {
        getData: vi.fn().mockRejectedValue(new Error('Query failed')),
        getAll: vi.fn().mockResolvedValue([]),
      });

      const handler = getRegisteredHandler('testQuery:getData');
      const result = await handler({}, { id: 'abc' });

      expect(result).toEqual({
        success: false,
        data: null,
        error: expect.objectContaining({
          code: 'UNKNOWN_ERROR',
          message: 'Query failed',
        }),
      });
    });

    it('preserves the error code when a DomainError is thrown', async () => {
      // DomainError.wrap creates a DomainError from a generic Error
      const domainErr = DomainError.wrap(new Error('session not found'), 'SESSION_NOT_FOUND');

      router.register(testCommandContract, {
        doSomething: vi.fn().mockRejectedValue(domainErr),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      const handler = getRegisteredHandler('test:doSomething');
      const result = await handler({}, { name: 'test' });

      expect(result).toEqual(
        expect.objectContaining({
          success: false,
          error: expect.objectContaining({
            code: 'SESSION_NOT_FOUND',
          }),
        }),
      );
    });

    it('keeps the code, message and metadata of a DomainError and adds the operation name', async () => {
      const domainErr = ErrorCatalog.createError('SESSION_NOT_FOUND', { sessionId: 'session-1' });
      router.register(testCommandContract, {
        doSomething: vi.fn().mockRejectedValue(domainErr),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      const result = await getRegisteredHandler('test:doSomething')({}, { name: 'test' });

      expect(result).toEqual({
        success: false,
        error: {
          code: 'SESSION_NOT_FOUND',
          message: 'Session not found',
          stack: domainErr.stack,
          metadata: { sessionId: 'session-1', operation: 'doSomething' },
        },
      });
    });

    it('omits the stack trace when the app is packaged', async () => {
      const electronApp = app as { isPackaged: boolean };
      electronApp.isPackaged = true;
      try {
        router.register(testCommandContract, {
          doSomething: vi.fn().mockRejectedValue(new Error('fail')),
          doVoid: vi.fn().mockResolvedValue(undefined),
        });

        const result = await getRegisteredHandler('test:doSomething')({}, { name: 'test' });

        expect(result).toEqual({
          success: false,
          error: { code: 'UNKNOWN_ERROR', message: 'fail', metadata: { operation: 'doSomething' } },
        });
      } finally {
        electronApp.isPackaged = false;
      }
    });

    it('outputs an error log on handler error', async () => {
      router.register(testCommandContract, {
        doSomething: vi.fn().mockRejectedValue(new Error('boom')),
        doVoid: vi.fn().mockResolvedValue(undefined),
      });

      const handler = getRegisteredHandler('test:doSomething');
      await handler({}, { name: 'test' });

      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.stringContaining('Command failed: doSomething'),
        expect.anything(),
        expect.objectContaining({
          operation: 'doSomething',
        }),
      );
    });
  });

  // ============================
  // z.void() input
  // ============================
  describe('response validation', () => {
    const invalidResponse = (operation: string, path: string) => ({
      code: 'IPC_INVALID_RESPONSE',
      message: `[${operation}] Invalid IPC response`,
      metadata: {
        context: operation,
        validationErrors: [{ path, message: expect.any(String) }],
      },
    });

    it('replaces a query result outside the contract with an IPC_INVALID_RESPONSE error', async () => {
      router.register(testQueryContract, {
        getData: vi.fn().mockResolvedValue({ value: 'not a number' }),
        getAll: vi.fn().mockResolvedValue([]),
      } as never);

      const result = await getRegisteredHandler('testQuery:getData')({}, { id: '1' });

      expect(result).toEqual({ success: false, data: null, error: invalidResponse('getData', 'data.value') });
      expect(mockLogger.error).toHaveBeenCalledWith(
        'Output validation failed: getData',
        'main',
        expect.objectContaining({ operation: 'getData', errors: expect.stringContaining('data.value') }),
      );
    });

    it('replaces a command result outside the contract with an IPC_INVALID_RESPONSE error', async () => {
      const contract = defineContract('strict', {
        create: command(
          z
            .object({ success: z.literal(true), data: z.object({ id: z.string() }) })
            .or(CommandResponseSchema.extend({ success: z.literal(false) })),
        ),
      });
      router.register(contract, { create: vi.fn().mockResolvedValue({ id: 7 }) } as never);

      const result = (await getRegisteredHandler('strict:create')({}, undefined)) as {
        success: boolean;
        error: { code: string };
      };

      expect(result.success).toBe(false);
      expect(result.error.code).toBe('IPC_INVALID_RESPONSE');
      expect(result).not.toHaveProperty('data');
    });

    it('sends a valid result as the handler built it', async () => {
      const data = { value: 42, extra: 'kept' };
      router.register(testQueryContract, {
        getData: vi.fn().mockResolvedValue(data),
        getAll: vi.fn().mockResolvedValue([]),
      } as never);

      const result = (await getRegisteredHandler('testQuery:getData')({}, { id: '1' })) as { data: unknown };

      expect(result).toEqual({ success: true, data });
      expect(result.data).toBe(data);
      expect(mockLogger.error).not.toHaveBeenCalled();
    });
  });

  describe('z.void() input', () => {
    it('z.void() input command skips payload validation and executes the handler', async () => {
      const mockHandler = vi.fn().mockResolvedValue('void-ok');

      router.register(testCommandContract, {
        doSomething: vi.fn().mockResolvedValue(undefined),
        doVoid: mockHandler,
      });

      const handler = getRegisteredHandler('test:doVoid');
      const result = await handler({}, undefined);

      expect(result).toEqual({ success: true, data: 'void-ok' });
      expect(mockHandler).toHaveBeenCalledTimes(1);
    });

    it('z.void() input does not cause a validation error even when payload is provided', async () => {
      const mockHandler = vi.fn().mockResolvedValue('ok');

      router.register(testCommandContract, {
        doSomething: vi.fn().mockResolvedValue(undefined),
        doVoid: mockHandler,
      });

      const handler = getRegisteredHandler('test:doVoid');
      const result = await handler({}, { unexpected: 'data' });

      // Should still succeed — void input skips validation
      expect(result).toEqual({ success: true, data: 'ok' });
    });

    it('z.void() input query executes the handler successfully', async () => {
      const mockHandler = vi.fn().mockResolvedValue(['x', 'y']);

      router.register(testQueryContract, {
        getData: vi.fn().mockResolvedValue({ value: 0 }),
        getAll: mockHandler,
      });

      const handler = getRegisteredHandler('testQuery:getAll');
      const result = await handler({}, undefined);

      expect(result).toEqual({ success: true, data: ['x', 'y'] });
    });
  });
});

it('requires Lane to supply settings defaults before forwarding them to the renderer', () => {
  type ReadSettings = LaneHandlers<typeof settingsContract>['getAppSettings'];
  type Incomplete = {
    connection: Record<never, never>;
    userPreferences: Record<never, never>;
    mqtt: { laneId: string };
  };
  expectTypeOf<() => Promise<AppSettingsDto>>().toExtend<ReadSettings>();
  expectTypeOf<() => Promise<Incomplete>>().not.toExtend<ReadSettings>();
});
