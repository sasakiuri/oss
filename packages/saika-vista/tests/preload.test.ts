// SPDX-License-Identifier: Apache-2.0
import type { AppUpdateSource } from '@sasakiuri/saika-updater/renderer';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import type { VistaHandlers } from '../src/main/ipcHandlers';
import type { VistaBridge } from '../src/shared/ipc';
import type { AppState, AudienceState } from '../src/shared/model';

import { screenConfig, snapshot } from './fixtures';
import { updateState } from './updateFixtures';

it('keeps the operator, audience and void responses distinct at registration', () => {
  expectTypeOf<ReturnType<VistaHandlers['getAudience']>>().toEqualTypeOf<Promise<AudienceState>>();
  expectTypeOf<ReturnType<VistaHandlers['getState']>>().toEqualTypeOf<Promise<AppState>>();
  expectTypeOf<ReturnType<VistaHandlers['rendered']>>().toEqualTypeOf<Promise<void>>();
  expectTypeOf<ReturnType<VistaHandlers['command']>>().toEqualTypeOf<Promise<void>>();
});

type Listener = (event: unknown, input?: unknown) => void;
const electron = vi.hoisted(() => ({
  exposed: new Map<string, unknown>(),
  listeners: new Map<string, Set<(event: unknown, input?: unknown) => void>>(),
  invoke: vi.fn(),
}));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (name: string, api: unknown) => electron.exposed.set(name, api) },
  ipcRenderer: {
    invoke: electron.invoke,
    on: (channel: string, listener: Listener) => {
      const listeners = electron.listeners.get(channel) ?? new Set();
      electron.listeners.set(channel, listeners.add(listener));
    },
    removeListener: (channel: string, listener: Listener) => electron.listeners.get(channel)?.delete(listener),
  },
}));

function send(channel: string, input?: unknown): void {
  for (const listener of electron.listeners.get(channel) ?? []) listener({ sender: 'main' }, input);
}

const appState: AppState = {
  local: {
    identity: { protocolVersion: 1, sourceId: 'display-one', bootId: 'boot', kind: 'display', name: 'Control PC' },
    controllerId: null,
    persistenceError: null,
    resumableSubjects: [],
    monitors: [{ id: 'monitor-one', name: 'HDMI 1', width: 1920, height: 1080, primary: true }],
    screens: [],
  },
  endpoints: ['http://192.0.2.1:45900'],
  controllerRelease: null,
  pairingSecret: 's'.repeat(43),
  sources: [],
  peers: [],
  snapshots: [{ snapshot: snapshot(), state: 'live', receivedAt: 1000, error: null }],
  error: null,
  loginStart: false,
};
const audienceState: AudienceState = {
  config: screenConfig(),
  entries: appState.snapshots,
  identifyUntil: 0,
};
const discovered = {
  identity: { protocolVersion: 1, sourceId: 'lane-one', bootId: 'boot', kind: 'lane', name: 'Lane one' },
  endpoint: 'http://192.0.2.4:45831',
} as const;

let vista: VistaBridge;
let audience: VistaBridge;
let audienceGlobals: string[];
let updates: AppUpdateSource;
beforeEach(async () => {
  electron.exposed.clear();
  electron.listeners.clear();
  electron.invoke.mockReset();
  vi.resetModules();
  await import('../src/preload/preload');
  audience = electron.exposed.get('vista') as VistaBridge;
  audienceGlobals = [...electron.exposed.keys()];
  electron.exposed.clear();
  vi.resetModules();
  const args = process.argv;
  try {
    process.argv = [...args, '--saika-vista-operator'];
    await import('../src/preload/preload');
  } finally {
    process.argv = args;
  }
  vista = electron.exposed.get('vista') as VistaBridge;
  updates = electron.exposed.get('vistaUpdates') as AppUpdateSource;
});

describe('Vista preload bridge', () => {
  it('exposes only audience operations unless main designates an operator', () => {
    expect(audienceGlobals).toEqual(['vista']);
    expect(Object.keys(audience).sort()).toEqual(['getAudience', 'onChange', 'rendered']);
    expect([...electron.exposed.keys()]).toEqual(['vista', 'vistaUpdates']);
    expect(Object.keys(vista).sort()).toEqual(['command', 'discover', 'getState', 'onChange']);
  });

  it('forwards each operator and audience request to its main-process channel', async () => {
    electron.invoke
      .mockResolvedValueOnce(appState)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([discovered])
      .mockResolvedValueOnce(audienceState)
      .mockResolvedValueOnce(undefined);
    await expect(vista.getState()).resolves.toEqual(appState);
    await expect(vista.command({ type: 'closeScreen', screenId: 'screen-one' })).resolves.toBeUndefined();
    await expect(vista.discover()).resolves.toEqual([discovered]);
    await expect(audience.getAudience()).resolves.toEqual(audienceState);
    await expect(audience.rendered(4)).resolves.toBeUndefined();

    expect(electron.invoke.mock.calls).toEqual([
      ['vista:state'],
      ['vista:command', { type: 'closeScreen', screenId: 'screen-one' }],
      ['vista:discover'],
      ['vista:audience'],
      ['vista:rendered', 4],
    ]);
  });

  it('refreshes receipts without requesting unchanged histories again and recovers from a failed refresh', async () => {
    const version = { sourceId: 'lane-one', subjectId: 'session-one', generation: 'reset-one', revision: 1 };
    const receipt = { unchanged: { ...version, capturedAt: 2010 }, state: 'stale', receivedAt: 2030, error: 'Stopped' };
    electron.invoke
      .mockResolvedValueOnce(audienceState)
      .mockResolvedValueOnce({ ...audienceState, entries: [receipt] })
      .mockResolvedValueOnce({
        ...audienceState,
        entries: [{ ...receipt, unchanged: { ...receipt.unchanged, revision: 2 } }],
      })
      .mockResolvedValueOnce(audienceState);
    await expect(audience.getAudience()).resolves.toEqual(audienceState);
    await expect(audience.getAudience()).resolves.toEqual({
      ...audienceState,
      entries: [
        {
          snapshot: { ...appState.snapshots[0]!.snapshot, capturedAt: 2010 },
          state: 'stale',
          receivedAt: 2030,
          error: 'Stopped',
        },
      ],
    });
    await expect(audience.getAudience()).rejects.toThrow(/revision/);
    await expect(audience.getAudience()).resolves.toEqual(audienceState);
    expect(electron.invoke.mock.calls).toEqual([
      ['vista:audience'],
      ['vista:audience-refresh', [version]],
      ['vista:audience-refresh', [version]],
      ['vista:audience'],
    ]);
  });

  it.each([true, false])(
    'keeps the latest validated revision when a slow read finishes last (failure: %s)',
    async (failure) => {
      let finish!: (value: unknown) => void;
      const deferred = new Promise((resolve) => {
        finish = resolve;
      });
      const revised = structuredClone(audienceState);
      revised.entries[0]!.snapshot.revision = 2;
      electron.invoke
        .mockResolvedValueOnce(audienceState)
        .mockReturnValueOnce(deferred)
        .mockResolvedValueOnce(revised)
        .mockResolvedValueOnce(revised);
      await audience.getAudience();
      const older = audience.getAudience();
      await expect(audience.getAudience()).resolves.toEqual(revised);
      finish(failure ? {} : audienceState);
      const [outcome] = await Promise.allSettled([older]);
      const rejected = { status: 'rejected', reason: expect.any(Error) };
      expect(outcome).toEqual(failure ? rejected : { status: 'fulfilled', value: audienceState });
      await audience.getAudience();
      expect(electron.invoke).toHaveBeenLastCalledWith('vista:audience-refresh', [
        expect.objectContaining({ revision: 2 }),
      ]);
    },
  );

  it('rejects invalid freshness metadata and never accepts a partial initial response', async () => {
    const receipt = {
      unchanged: {
        sourceId: 'lane-one',
        subjectId: 'session-one',
        generation: 'reset-one',
        revision: 1,
        capturedAt: 2000,
      },
      state: 'live',
      receivedAt: 2010,
      error: null,
    };
    electron.invoke
      .mockResolvedValueOnce({ ...audienceState, entries: [receipt] })
      .mockResolvedValueOnce(audienceState)
      .mockResolvedValueOnce({ ...audienceState, entries: [{ ...receipt, receivedAt: 'now' }] });
    await expect(audience.getAudience()).rejects.toThrow();
    await expect(audience.getAudience()).resolves.toEqual(audienceState);
    await expect(audience.getAudience()).rejects.toThrow();
  });

  it('rejects a response that does not match its contract', async () => {
    electron.invoke
      .mockResolvedValueOnce({ screens: [] })
      .mockResolvedValueOnce({ ...audienceState, identifyUntil: 'yes' })
      .mockResolvedValueOnce([{ endpoint: 'http://192.0.2.4:45900' }])
      .mockResolvedValueOnce({ unexpected: true });

    await expect(vista.getState()).rejects.toThrow();
    await expect(audience.getAudience()).rejects.toThrow();
    await expect(vista.discover()).rejects.toThrow();
    await expect(audience.rendered(4)).rejects.toThrow();
  });

  it('passes a failed request on as its rejection', async () => {
    electron.invoke.mockRejectedValueOnce(new Error('This operation requires the local operator window'));

    await expect(vista.getState()).rejects.toThrow('local operator window');
  });

  it('notifies change subscribers without passing the IPC event until they unsubscribe', () => {
    const callback = vi.fn();
    const unsubscribe = vista.onChange(callback);

    send('vista:changed');
    expect(callback).toHaveBeenCalledExactlyOnceWith();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    send('vista:changed', { leaked: true });
    expect(callback).toHaveBeenCalledOnce();

    unsubscribe();
    send('vista:changed');
    expect(callback).toHaveBeenCalledOnce();
    expect(electron.listeners.get('vista:changed')?.size).toBe(0);
  });
});

describe('Vista preload update bridge', () => {
  it('reads and checks the update state through the response envelope', async () => {
    electron.invoke
      .mockResolvedValueOnce({ success: true, data: updateState })
      .mockResolvedValueOnce({ success: true, data: { ...updateState, status: 'checking' } });

    await expect(updates.getState()).resolves.toEqual(updateState);
    await expect(updates.check()).resolves.toMatchObject({ status: 'checking' });
    expect(electron.invoke.mock.calls).toEqual([['vista:updates-state'], ['vista:updates-check']]);
  });

  it('rejects a malformed update response from the main process', async () => {
    electron.invoke
      .mockResolvedValueOnce({ success: true, data: { status: 'unknown' } })
      .mockResolvedValueOnce(updateState);

    await expect(updates.getState()).rejects.toThrow();
    await expect(updates.check()).rejects.toThrow();
  });

  it('rejects with the message of a failed update response', async () => {
    const error = { code: 'UNKNOWN_ERROR', message: 'Vista is restarting to install an update.' };
    electron.invoke
      .mockResolvedValueOnce({ success: false, data: null, error })
      .mockResolvedValueOnce({ success: false, error })
      .mockResolvedValueOnce({ success: false, error: { ...error, message: 'Update installation was cancelled.' } });

    await expect(updates.getState()).rejects.toThrow(/^Vista is restarting to install an update\.$/);
    await expect(updates.check()).rejects.toThrow(/^Vista is restarting to install an update\.$/);
    await expect(updates.install()).rejects.toThrow(/^Update installation was cancelled\.$/);
  });

  it('asks the main process to install the downloaded update', async () => {
    electron.invoke.mockResolvedValueOnce({ success: true });

    await expect(updates.install()).resolves.toBeUndefined();
    expect(electron.invoke).toHaveBeenCalledExactlyOnceWith('vista:updates-install');
  });

  it('delivers validated update changes until the subscriber unsubscribes', () => {
    const callback = vi.fn();
    const unsubscribe = updates.onChange(callback);

    send('vista:updates-changed', { ...updateState, status: 'checking' });
    expect(callback).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ status: 'checking' }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    send('vista:updates-changed', { status: 'unknown' });
    expect(callback).toHaveBeenCalledOnce();

    unsubscribe();
    send('vista:updates-changed', updateState);
    expect(callback).toHaveBeenCalledOnce();
  });
});
