// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';

import {
  command,
  CommandResponseSchema,
  defineContract,
  query,
  queryResponseSchema,
  type InferHandlers,
} from '../src/index';
import { createProcedureBridge, createProcedureBridges } from '../src/preload';

const mockInvoke = vi.fn();
const ipcRenderer = { invoke: mockInvoke };

describe('createProcedureBridge', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('should create bridge with correct keys from contract', () => {
    const contract = defineContract('test', {
      doSomething: command(z.object({ id: z.string() }), CommandResponseSchema),
      getItems: query(queryResponseSchema(z.array(z.string()))),
    });

    const bridge = createProcedureBridge(ipcRenderer, contract);

    expect(bridge).toHaveProperty('doSomething');
    expect(bridge).toHaveProperty('getItems');
    expect(typeof bridge.doSomething).toBe('function');
    expect(typeof bridge.getItems).toBe('function');
  });

  it('exposes every declared procedure as an own method, even when a name also exists on Object', async () => {
    const contract = defineContract('desk', {
      ['__proto__']: command(z.string(), CommandResponseSchema),
      constructor: command(CommandResponseSchema, { channel: 'desk:build' }),
    });
    const bridge = createProcedureBridge(ipcRenderer, contract);
    expect(Object.keys(contract.channels)).toEqual(['__proto__', 'constructor']);
    expect(Object.keys(bridge)).toEqual(Object.keys(contract.channels));
    await bridge.__proto__('input');
    await bridge.constructor();
    expect(mockInvoke.mock.calls).toEqual([['desk:__proto__', 'input'], ['desk:build']]);
  });

  it('should call invoke with channel and payload for input procedures', async () => {
    const contract = defineContract('ns', {
      save: command(z.object({ name: z.string() }), CommandResponseSchema),
    });

    const bridge = createProcedureBridge(ipcRenderer, contract);
    mockInvoke.mockResolvedValue({ success: true });

    await bridge.save({ name: 'test' });

    expect(mockInvoke).toHaveBeenCalledWith('ns:save', { name: 'test' });
  });

  it('forwards the original archive number and types the handler with the parsed number', async () => {
    const contract = defineContract('archives', {
      lookup: query(z.string().transform(Number), queryResponseSchema(z.string())),
    });
    const bridge = createProcedureBridge(ipcRenderer, contract);

    expectTypeOf(bridge.lookup).parameter(0).toEqualTypeOf<string>();
    expectTypeOf<InferHandlers<typeof contract>['lookup']>().parameter(0).toEqualTypeOf<number>();
    await bridge.lookup('0042');
    expect(mockInvoke).toHaveBeenCalledExactlyOnceWith('archives:lookup', '0042');
  });

  it('should call invoke with channel only for void input procedures', async () => {
    const contract = defineContract('ns', {
      reset: command(CommandResponseSchema),
    });

    const bridge = createProcedureBridge(ipcRenderer, contract);
    mockInvoke.mockResolvedValue({ success: true });

    await bridge.reset();

    expect(mockInvoke).toHaveBeenCalledWith('ns:reset');
  });

  it('should use channel override when specified', async () => {
    const contract = defineContract('ns', {
      action: command(CommandResponseSchema, { channel: 'custom:channel' }),
    });

    const bridge = createProcedureBridge(ipcRenderer, contract);
    mockInvoke.mockResolvedValue({ success: true });

    await bridge.action();

    expect(mockInvoke).toHaveBeenCalledWith('custom:channel');
  });

  it('should return the promise from invoke', async () => {
    const contract = defineContract('ns', {
      fetch: query(z.object({ id: z.string() }), queryResponseSchema(z.object({ value: z.number() }))),
    });

    const bridge = createProcedureBridge(ipcRenderer, contract);
    const expected = { success: true, data: { value: 42 } };
    mockInvoke.mockResolvedValue(expected);

    const result = await bridge.fetch({ id: 'abc' });

    expect(result).toEqual(expected);
  });

  it('should handle multiple procedures in a single contract', async () => {
    const contract = defineContract('multi', {
      create: command(z.object({ name: z.string() }), CommandResponseSchema),
      delete: command(z.object({ id: z.string() }), CommandResponseSchema),
      list: query(queryResponseSchema(z.array(z.string()))),
    });

    const bridge = createProcedureBridge(ipcRenderer, contract);
    mockInvoke.mockResolvedValue({ success: true });

    await bridge.create({ name: 'item' });
    await bridge.delete({ id: '123' });
    await bridge.list();

    expect(mockInvoke).toHaveBeenCalledTimes(3);
    expect(mockInvoke).toHaveBeenNthCalledWith(1, 'multi:create', { name: 'item' });
    expect(mockInvoke).toHaveBeenNthCalledWith(2, 'multi:delete', { id: '123' });
    expect(mockInvoke).toHaveBeenNthCalledWith(3, 'multi:list');
  });

  it('should propagate rejection from invoke', async () => {
    const contract = defineContract('ns', {
      failing: command(CommandResponseSchema),
    });

    const bridge = createProcedureBridge(ipcRenderer, contract);
    mockInvoke.mockRejectedValue(new Error('IPC failure'));

    await expect(bridge.failing()).rejects.toThrow('IPC failure');
  });

  it('calls invoke as a method of the given ipcRenderer', async () => {
    const contract = defineContract('ns', {
      reset: command(CommandResponseSchema),
    });
    const receivers: unknown[] = [];
    const renderer = {
      invoke(this: unknown) {
        receivers.push(this);
        return Promise.resolve({ success: true });
      },
    };

    await createProcedureBridge(renderer, contract).reset();

    expect(receivers).toEqual([renderer]);
  });
});

it('maps renderer namespace aliases and channel overrides independently', async () => {
  const bridge = createProcedureBridges(ipcRenderer, {
    window: defineContract('native-window', { close: command(CommandResponseSchema) }),
    updates: defineContract('updater', { check: command(CommandResponseSchema, { channel: 'app:check' }) }),
  });
  mockInvoke.mockClear();
  await bridge.window.close();
  await bridge.updates.check();
  expect(mockInvoke.mock.calls).toEqual([['native-window:close'], ['app:check']]);
});
