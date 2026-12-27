// SPDX-License-Identifier: Apache-2.0
import { ipcMain } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { command, CommandResponseSchema, defineContract } from '../src/index';
import { IpcProcedureRegistry } from '../src/main';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), removeHandler: vi.fn() } }));

const settings = defineContract('settings', {
  save: command(CommandResponseSchema),
  reset: command(CommandResponseSchema, { channel: 'preferences:reset' }),
});
const handlers = { save: vi.fn(), reset: vi.fn() };
const createListener = vi.fn<Parameters<IpcProcedureRegistry['register']>[2]>(({ handler }) => handler);

describe('IpcProcedureRegistry', () => {
  let registry: IpcProcedureRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    registry = new IpcProcedureRegistry({
      missingHandler: (namespace, key) => new Error(`Missing ${namespace}.${key}`),
      duplicateChannel: (channel) => new Error(`Duplicate ${channel}`),
    });
  });

  it('installs the listener for each binding, including channel overrides', () => {
    registry.register(settings, handlers, createListener);

    for (const key of ['save', 'reset'] as const) {
      expect(createListener).toHaveBeenCalledWith({
        key,
        channel: settings.channels[key],
        proc: settings.procedures[key],
        handler: handlers[key],
      });
      expect(ipcMain.handle).toHaveBeenCalledWith(settings.channels[key], handlers[key]);
    }
  });

  it('leaves every channel available when a later binding is missing', () => {
    // @ts-expect-error Exercise an incomplete handler map supplied at runtime.
    expect(() => registry.register(settings, { save: handlers.save }, createListener)).toThrow(
      'Missing settings.reset',
    );
    expect(ipcMain.handle).not.toHaveBeenCalled();

    registry.register(settings, handlers, createListener);
    expect(ipcMain.handle).toHaveBeenCalledTimes(2);
  });

  it('requires a callable handler on the handler map itself', () => {
    const contract = defineContract('example', {
      save: command(CommandResponseSchema),
      toString: command(CommandResponseSchema),
    });
    for (const invalid of [{ save: vi.fn() }, { save: vi.fn(), toString: true }]) {
      // @ts-expect-error A runtime handler table can be incomplete or have a non-callable value.
      expect(() => registry.register(contract, invalid, createListener)).toThrow('Missing example.toString');
      expect(ipcMain.handle).not.toHaveBeenCalled();
    }
    const own = vi.fn();
    registry.register(contract, { save: vi.fn(), toString: own }, createListener);
    expect(ipcMain.handle).toHaveBeenCalledWith('example:toString', own);
  });

  it('rejects colliding channels within the same contract before installing listeners', () => {
    const aliases = defineContract('settings', {
      save: command(CommandResponseSchema),
      reset: command(CommandResponseSchema, { channel: 'settings:save' }),
    });
    expect(() => registry.register(aliases, handlers, createListener)).toThrow('Duplicate settings:save');
    expect(ipcMain.handle).not.toHaveBeenCalled();
  });

  it('preserves an earlier contract when a later contract claims its channel', () => {
    registry.register(settings, handlers, createListener);
    const account = defineContract('account', {
      reset: command(CommandResponseSchema, { channel: 'preferences:reset' }),
    });

    expect(() => registry.register(account, { reset: vi.fn() }, createListener)).toThrow('Duplicate preferences:reset');
    expect(ipcMain.handle).toHaveBeenCalledTimes(2);
    expect(ipcMain.removeHandler).not.toHaveBeenCalled();
  });

  it('rolls back only its successful registrations when Electron rejects a channel and allows retry', () => {
    vi.mocked(ipcMain.handle)
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error('Already installed in Electron');
      });
    expect(() => registry.register(settings, handlers, createListener)).toThrow('Already installed in Electron');
    expect(ipcMain.removeHandler).toHaveBeenCalledExactlyOnceWith('settings:save');

    vi.mocked(ipcMain.handle).mockClear();
    registry.register(settings, handlers, createListener);
    expect(vi.mocked(ipcMain.handle).mock.calls.map(([channel]) => channel)).toEqual([
      'settings:save',
      'preferences:reset',
    ]);
  });
});
