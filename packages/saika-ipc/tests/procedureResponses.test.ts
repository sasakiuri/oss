// SPDX-License-Identifier: Apache-2.0
import { ipcMain, type IpcMainInvokeEvent } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { command, CommandResponseSchema, defineContract, query, queryResponseSchema } from '../src/index';
import { IpcProcedureRegistry, type ProcedureResponsePolicy } from '../src/main';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }));

const event = { sender: { id: 5 } } as IpcMainInvokeEvent;
const registration = { missingHandler: () => new Error('Missing'), duplicateChannel: () => new Error('Duplicate') };
const procedures = defineContract('records', {
  read: query(z.object({ id: z.string().trim() }), queryResponseSchema(z.object({ name: z.string().trim() })), {
    channel: 'old:read',
  }),
  reset: command(CommandResponseSchema),
});

function setup<Output extends 'parsed' | 'received'>(output: Output) {
  const registry = new IpcProcedureRegistry<Output>(registration);
  const handlers = {
    read: vi.fn(async () => ({ name: ' One ', extra: true })),
    reset: vi.fn(async () => undefined),
  };
  const policy = {
    output,
    authorize: () => true,
    invalidInput: vi.fn(() => ({ code: 'INPUT', message: 'Bad input' })),
    invalidOutput: vi.fn(() => ({ code: 'OUTPUT', message: 'Bad output' })),
    failed: vi.fn(() => ({ code: 'CALL', message: 'Failed' })),
  } satisfies ProcedureResponsePolicy<Output>;
  return { registry, handlers, policy };
}

function invoke(index: number, payload?: unknown) {
  return vi.mocked(ipcMain.handle).mock.calls[index]![1](event, payload);
}

describe('procedure response envelopes', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['parsed', 'received'] as const)('handles throwing input transforms before invocation (%s)', async (mode) => {
    const { registry, handlers, policy } = setup(mode);
    const transform = z.string().transform((value) => new Date(value).toISOString());
    const contract = defineContract('dates', {
      read: query(transform, queryResponseSchema(z.object({ name: z.string() }))),
      reset: command(transform, CommandResponseSchema),
    });
    const middleware = vi.fn();
    registry.registerResponses(contract, handlers, { ...policy, invoke: middleware });

    const error = { code: 'INPUT', message: 'Bad input' };
    await expect(invoke(0, 'not a date')).resolves.toMatchObject({ success: false, data: null, error });
    const failed = await invoke(1, 'not a date');
    expect(failed).toMatchObject({ success: false, error });
    expect(failed).not.toHaveProperty('data');
    expect(policy.invalidInput).toHaveBeenCalledTimes(2);
    expect(policy.failed).not.toHaveBeenCalled();
    expect(middleware).not.toHaveBeenCalled();
    expect(handlers.read).not.toHaveBeenCalled();
    expect(handlers.reset).not.toHaveBeenCalled();
  });

  it('replaces a throwing output schema once even when the handler also fails', async () => {
    const { registry, policy } = setup('received');
    const transform = vi.fn(() => {
      throw new Error('Internal transform details');
    });
    const contract = defineContract('records', { read: query(z.unknown().transform(transform)) });
    const read = vi.fn().mockResolvedValueOnce('ok').mockRejectedValueOnce(new Error('Read failed'));
    registry.registerResponses(contract, { read }, policy);

    for (let index = 0; index < 2; index++) {
      const failure = await invoke(0);
      expect(failure).toMatchObject({ success: false, data: null, error: { code: 'OUTPUT' } });
      expect(JSON.stringify(failure)).not.toContain('Internal transform details');
    }
    expect(transform).toHaveBeenCalledTimes(2);
    expect(policy.invalidOutput).toHaveBeenCalledTimes(2);
    expect(policy.failed).toHaveBeenCalledOnce();
  });

  it('checks the sender and raw payload before validation, including for void commands', async () => {
    const { registry, handlers, policy } = setup('received');
    const denied = { code: 'IPC_FORBIDDEN', message: 'This window cannot perform this operation.' };
    const authorize = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true);
    registry.registerResponses(procedures, handlers, { ...policy, authorize });
    const input = { id: 1 };
    await expect(invoke(0, input)).resolves.toStrictEqual({ success: false, data: null, error: denied });
    expect(authorize).toHaveBeenCalledWith({ key: 'read', channel: 'old:read', kind: 'query' }, event, input);
    await expect(invoke(1, 'unparsed')).resolves.toStrictEqual({ success: false, error: denied });
    expect(authorize).toHaveBeenCalledWith(
      { key: 'reset', channel: 'records:reset', kind: 'command' },
      event,
      'unparsed',
    );
    expect(policy.invalidInput).not.toHaveBeenCalled();
    expect(handlers.read).not.toHaveBeenCalled();
    expect(handlers.reset).not.toHaveBeenCalled();
    await expect(invoke(0, { id: ' A ' })).resolves.toMatchObject({ success: true });
    expect(handlers.read).toHaveBeenCalledExactlyOnceWith({ id: 'A' }, event);
  });

  it('denies a failed or invalid access decision before dispatch and without returning policy details', async () => {
    const { registry, handlers, policy } = setup('parsed');
    const authorize = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('Private window state');
      })
      .mockReturnValueOnce({ allowed: false })
      .mockReturnValueOnce(true);
    registry.registerResponses(procedures, handlers, { ...policy, authorize });
    const error = { code: 'IPC_FORBIDDEN', message: 'This window cannot perform this operation.' };
    await expect(invoke(0, { id: 'A' })).resolves.toStrictEqual({ success: false, data: null, error });
    await expect(invoke(1)).resolves.toStrictEqual({ success: false, error });
    expect(handlers.read).not.toHaveBeenCalled();
    expect(handlers.reset).not.toHaveBeenCalled();
    expect(policy.failed).not.toHaveBeenCalled();
    await expect(invoke(1)).resolves.toMatchObject({ success: true });
    expect(handlers.reset).toHaveBeenCalledOnce();
  });

  it('keeps projections local to each overlapping read and validates the projected value', async () => {
    const { registry, handlers, policy } = setup('parsed');
    const project = vi.fn(() => ({ name: ' Public ' }));
    const authorize = vi
      .fn()
      .mockReturnValueOnce(project)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(() => ({}));
    registry.registerResponses(procedures, handlers, {
      ...policy,
      authorize,
      invoke: async (_operation, _event, next) => {
        await next();
        return { name: ' Private ', extra: true };
      },
    });

    const board = invoke(0, { id: 'A' });
    const main = invoke(0, { id: 'A' });
    await expect(main).resolves.toStrictEqual({ success: true, data: { name: 'Private' } });
    await expect(board).resolves.toStrictEqual({ success: true, data: { name: 'Public' } });
    expect(project).toHaveBeenCalledExactlyOnceWith({ name: ' Private ', extra: true });
    await expect(invoke(0, { id: 'A' })).resolves.toMatchObject({
      success: false,
      data: null,
      error: { code: 'OUTPUT' },
    });
  });

  it('validates the input before middleware and delivers the parsed query output', async () => {
    const { registry, handlers, policy } = setup('parsed');
    const middleware = vi.fn<NonNullable<ProcedureResponsePolicy<'parsed'>['invoke']>>((_operation, _event, next) =>
      next(),
    );
    registry.registerResponses(procedures, handlers, { ...policy, invoke: middleware });
    await expect(invoke(0, { id: 1 })).resolves.toMatchObject({
      success: false,
      data: null,
      error: { code: 'INPUT', metadata: { context: 'read', validationErrors: [{ path: 'id' }] } },
    });
    expect(policy.invalidInput).toHaveBeenCalledWith(
      expect.objectContaining({
        key: 'read',
        channel: 'old:read',
        kind: 'query',
        summary: expect.stringMatching(/^id: /),
      }),
    );
    expect(middleware).not.toHaveBeenCalled();
    expect(handlers.read).not.toHaveBeenCalled();
    await expect(invoke(0, { id: ' A ', ignored: true })).resolves.toStrictEqual({
      success: true,
      data: { name: 'One' },
    });
    expect(middleware).toHaveBeenCalledWith(
      { key: 'read', channel: 'old:read', kind: 'query' },
      event,
      expect.any(Function),
    );
    expect(handlers.read).toHaveBeenCalledWith({ id: 'A' }, event);
    await expect(invoke(1, 'ignored')).resolves.toStrictEqual({ success: true });
    expect(handlers.reset).toHaveBeenCalledWith(event);
  });

  it('keeps the received result and explicit undefined command data when forwarding', async () => {
    const { registry, handlers, policy } = setup('received');
    const data = { name: ' Original ', extra: true };
    handlers.read.mockResolvedValueOnce(data);
    registry.registerResponses(procedures, handlers, policy);
    expect((await invoke(0, { id: 'A' })).data).toBe(data);
    await expect(invoke(1)).resolves.toStrictEqual({ success: true, data: undefined });
    expect(handlers.reset).toHaveBeenCalledWith(event);
  });

  it('wraps a middleware rejection without invoking the command or adding a query result', async () => {
    const { registry, handlers, policy } = setup('parsed');
    const error = new Error('Blocked');
    registry.registerResponses(procedures, handlers, {
      ...policy,
      invoke: async () => {
        throw error;
      },
    });
    await expect(invoke(1)).resolves.toStrictEqual({ success: false, error: { code: 'CALL', message: 'Failed' } });
    expect(handlers.reset).not.toHaveBeenCalled();
    expect(policy.failed).toHaveBeenCalledWith({ key: 'reset', channel: 'records:reset', kind: 'command' }, error);
  });

  it('rejects an invalid output in received mode and validates input errors only once', async () => {
    const { registry, policy } = setup('received');
    const strict = defineContract('test', {
      read: query(z.string(), z.object({ success: z.literal(true), data: z.number() })),
    });
    registry.registerResponses(strict, { read: vi.fn().mockResolvedValue('invalid') }, policy);
    const failure = {
      success: false,
      data: null,
      error: { code: 'OUTPUT', metadata: { context: 'read' } },
    };
    await expect(invoke(0, 'ok')).resolves.toMatchObject(failure);
    expect(policy.invalidOutput).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: expect.stringMatching(/^data: /),
        issues: [expect.objectContaining({ path: 'data' })],
      }),
    );
    await expect(invoke(0, false)).resolves.toMatchObject(failure);
    expect(policy.invalidInput).toHaveBeenCalledOnce();
    expect(policy.invalidOutput).toHaveBeenCalledTimes(2);
    expect(policy.failed).not.toHaveBeenCalled();
  });
});
