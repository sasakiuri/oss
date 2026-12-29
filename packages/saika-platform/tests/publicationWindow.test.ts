// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from 'node:events';
import { link, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';

import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openPublicationWindow } from '../src/publicationWindow';

const FINGERPRINT = 'ab:'.repeat(31) + 'ab';

const electron = vi.hoisted(() => {
  const state = {
    switchValue: '',
    windows: [] as Array<Record<string, unknown>>,
    viewer: undefined as Record<string, unknown> | undefined,
    loadURL: (_url: string): Promise<void> => Promise.resolve(),
  };
  return { state };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

vi.mock('node:crypto', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:crypto')>()),
  X509Certificate: class {
    readonly fingerprint256: string;
    constructor(data: string) {
      if (data === 'invalid') throw new Error('Invalid certificate');
      this.fingerprint256 = data;
    }
  },
}));

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  class MockWindow extends Emitter {
    readonly webContents = Object.assign(new Emitter(), { setWindowOpenHandler: vi.fn() });
    readonly options: unknown;
    destroyed = false;
    readonly close = vi.fn(() => {
      this.destroyed = true;
      this.emit('closed');
    });
    readonly destroy = vi.fn(() => {
      this.destroyed = true;
      this.emit('closed');
    });
    readonly loadURL = vi.fn((url: string) => electron.state.loadURL(url));
    constructor(options: unknown) {
      super();
      this.options = options;
      electron.state.windows.push(this as unknown as Record<string, unknown>);
    }
    isDestroyed() {
      return this.destroyed;
    }
  }
  return {
    app: { commandLine: { getSwitchValue: vi.fn(() => electron.state.switchValue) } },
    BrowserWindow: MockWindow,
    dialog: { showMessageBox: vi.fn(async () => ({ response: 0 })) },
    session: {
      fromPartition: vi.fn(() => {
        const viewer = Object.assign(new Emitter(), {
          closeAllConnections: vi.fn(async () => undefined),
          clearData: vi.fn(async () => undefined),
          setPermissionCheckHandler: vi.fn(),
          setPermissionRequestHandler: vi.fn(),
          webRequest: { onBeforeRequest: vi.fn() },
        });
        electron.state.viewer = viewer as unknown as Record<string, unknown>;
        return viewer;
      }),
    },
  };
});

const { dialog, session } = await import('electron');

function parentWindow(destroyed = () => false) {
  return { isDestroyed: vi.fn(destroyed) } as unknown as BrowserWindow;
}

type MockWindow = EventEmitter & {
  webContents: EventEmitter & { setWindowOpenHandler: ReturnType<typeof vi.fn> };
  options: { parent: unknown; webPreferences: Record<string, unknown> };
  close: () => void;
  destroy: () => void;
  loadURL: ReturnType<typeof vi.fn>;
  destroyed: boolean;
};

let directory: string;

async function configure(config: unknown) {
  electron.state.switchValue = join(directory, 'display.json');
  await writeFile(electron.state.switchValue, typeof config === 'string' ? config : JSON.stringify(config));
}

const enrolled = { origin: 'https://results.example.test', viewerFingerprint: FINGERPRINT };

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'saika-publication-window-'));
  electron.state.switchValue = '';
  electron.state.windows = [];
  electron.state.viewer = undefined;
  electron.state.loadURL = () => Promise.resolve();
  vi.mocked(dialog.showMessageBox).mockReset();
  vi.mocked(session.fromPartition).mockClear();
});

afterEach(async () => {
  vi.mocked(open).mockReset();
  await rm(directory, { recursive: true, force: true });
});

describe('openPublicationWindow', () => {
  it('does nothing without an enrolled display', async () => {
    await openPublicationWindow(parentWindow());
    expect(electron.state.windows).toEqual([]);
    expect(session.fromPartition).not.toHaveBeenCalled();
  });

  it.each([
    ['an unreadable file', '{'],
    ['an invalid fingerprint', { ...enrolled, viewerFingerprint: 'ab' }],
    ['a plain HTTP origin', { ...enrolled, origin: 'http://results.example.test' }],
    ['an origin with a path', { ...enrolled, origin: 'https://results.example.test/board' }],
    ['a normalized path', { ...enrolled, origin: 'https://results.example.test/board/..' }],
    ['a malformed origin', { ...enrolled, origin: 'https:results.example.test' }],
    ['a hidden control character', { ...enrolled, origin: 'https://res\nults.example.test' }],
    ['a trailing control character', { ...enrolled, origin: 'https://results.example.test\u0000' }],
    ['an empty port', { ...enrolled, origin: 'https://results.example.test:/' }],
    ['a zero port', { ...enrolled, origin: 'https://results.example.test:0' }],
    ['credentials', { ...enrolled, origin: 'https://guest@results.example.test' }],
    ['an ambiguous origin', '{"orig\\u0069n":"https://other.example.test",' + JSON.stringify(enrolled).slice(1)],
    ['an oversized enrollment', JSON.stringify(enrolled) + ' '.repeat(64 * 1024)],
  ])('reports %s to the role window without opening a viewer', async (_case, config) => {
    await configure(config);
    const parent = parentWindow();
    await openPublicationWindow(parent);
    expect(electron.state.windows).toEqual([]);
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      parent,
      expect.objectContaining({ type: 'error', title: 'Results Book', message: expect.any(String) }),
    );
  });

  it.each(['grows', 'shrinks'])(
    'rejects an enrollment that %s during the read even if both versions parse',
    async (change) => {
      const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
      const content = JSON.stringify(enrolled);
      await configure(change === 'grows' ? content : content + ' ');
      const file = electron.state.switchValue;
      let opened: Awaited<ReturnType<typeof open>> | undefined;
      vi.mocked(open).mockImplementationOnce(async (...args) => {
        const handle = await fs.open(...args);
        const stat = await handle.stat({ bigint: true });
        vi.spyOn(handle, 'stat').mockResolvedValueOnce(stat);
        opened = handle;
        await writeFile(file, change === 'grows' ? content + ' ' : content);
        return handle;
      });
      await openPublicationWindow(parentWindow());
      expect(opened?.fd).toBe(-1);
      expect(electron.state.windows).toEqual([]);
      expect(dialog.showMessageBox).toHaveBeenCalledOnce();
    },
  );

  it('does not include enrollment contents in error dialogs', async () => {
    await configure('private-file-content');
    await openPublicationWindow(parentWindow());
    expect(dialog.showMessageBox).toHaveBeenCalledOnce();
    expect(JSON.stringify(vi.mocked(dialog.showMessageBox).mock.calls)).not.toContain('private-file');
  });

  it('rejects malformed UTF-8 instead of changing the enrolled hostname', async () => {
    await configure(enrolled);
    const bytes = Buffer.from(JSON.stringify(enrolled));
    bytes[bytes.indexOf('results')] = 0xff;
    await writeFile(electron.state.switchValue, bytes);
    await openPublicationWindow(parentWindow());
    expect(electron.state.windows).toEqual([]);
  });

  it.for(['hard', 'symbolic'])('does not read a %s link as an enrollment', async (kind, context) => {
    if (kind === 'symbolic' && process.platform === 'win32') context.skip();
    await configure(enrolled);
    const alias = join(directory, 'alias.json');
    await (kind === 'hard' ? link : symlink)(electron.state.switchValue, alias);
    electron.state.switchValue = alias;
    await openPublicationWindow(parentWindow());
    expect(electron.state.windows).toEqual([]);
    expect(dialog.showMessageBox).toHaveBeenCalledOnce();
  });

  it('opens nothing when the role window closed while the enrollment was read', async () => {
    await configure(enrolled);
    await openPublicationWindow(parentWindow(() => true));
    expect(electron.state.windows).toEqual([]);
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('opens a sandboxed read-only viewer that stays on the enrolled origin', async () => {
    await configure(enrolled);
    const parent = parentWindow();
    await openPublicationWindow(parent);

    const window = electron.state.windows[0] as unknown as MockWindow;
    const viewer = electron.state.viewer as unknown as EventEmitter & {
      closeAllConnections: ReturnType<typeof vi.fn>;
      clearData: ReturnType<typeof vi.fn>;
      setPermissionCheckHandler: ReturnType<typeof vi.fn>;
      setPermissionRequestHandler: ReturnType<typeof vi.fn>;
      webRequest: { onBeforeRequest: ReturnType<typeof vi.fn> };
    };
    expect(session.fromPartition).toHaveBeenCalledWith(expect.stringMatching(/^results-book-viewer/u), {
      cache: false,
    });
    expect(window.options).toMatchObject({
      parent,
      webPreferences: { session: viewer, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    expect(window.loadURL).toHaveBeenCalledWith('https://results.example.test/');
    expect(dialog.showMessageBox).not.toHaveBeenCalled();

    expect(viewer.setPermissionCheckHandler.mock.calls[0]![0]()).toBe(false);
    const reply = vi.fn();
    viewer.setPermissionRequestHandler.mock.calls[0]![0]({}, 'media', reply);
    expect(reply).toHaveBeenCalledWith(false);
    const filter = viewer.webRequest.onBeforeRequest.mock.calls[0]![0] as (
      request: { url: string; method: string },
      reply: (response: { cancel: boolean }) => void,
    ) => void;
    const cancelled = (url: string, method = 'GET') => {
      let response: { cancel: boolean } | undefined;
      filter({ url, method }, (value) => (response = value));
      return response!.cancel;
    };
    expect(cancelled('https://results.example.test/board')).toBe(false);
    expect(cancelled('https://results.example.test/board', 'POST')).toBe(true);
    expect(cancelled('wss://results.example.test/subscriptions')).toBe(false);
    expect(cancelled('wss://results.example.test/other')).toBe(true);
    expect(cancelled('https://elsewhere.example.test/')).toBe(true);
    expect(cancelled('blob:https://results.example.test/id')).toBe(true);
    expect(cancelled('https://user:password@results.example.test/')).toBe(true);
    expect(cancelled('wss://results.example.test/subscriptions', 'POST')).toBe(true);
    expect(cancelled('wss://results.example.test/subscriptions?token=value')).toBe(true);
    expect(cancelled('wss://user@results.example.test/subscriptions')).toBe(true);
    expect(cancelled('wss://results.example.test:8443/subscriptions')).toBe(true);
    expect(cancelled('invalid')).toBe(true);

    expect(window.webContents.setWindowOpenHandler.mock.calls[0]![0]()).toEqual({ action: 'deny' });
    const navigation = ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview'];
    const blocked = navigation.filter((name) => {
      const event = { preventDefault: vi.fn() };
      window.webContents.emit(name, event);
      return event.preventDefault.mock.calls.length === 1;
    });
    expect(blocked).toEqual(navigation);
    const download = { preventDefault: vi.fn() };
    viewer.emit('will-download', download);
    expect(download.preventDefault).toHaveBeenCalledOnce();
    window.emit('closed');
    expect(viewer.listenerCount('will-download')).toBe(0);
    expect(viewer.closeAllConnections).toHaveBeenCalledOnce();
    expect(viewer.clearData).toHaveBeenCalledOnce();
  });

  it('starts a new in-memory session on every opening, including when returning to an earlier identity', async () => {
    const parent = parentWindow();
    const second = 'cd:'.repeat(31) + 'cd';
    for (const viewerFingerprint of [FINGERPRINT, second, FINGERPRINT]) {
      await configure({ ...enrolled, viewerFingerprint });
      await openPublicationWindow(parent);
      const display = electron.state.windows.at(-1) as unknown as MockWindow;
      display.close();
    }

    const partitions = vi.mocked(session.fromPartition).mock.calls.map(([partition]) => partition);
    expect(partitions).toHaveLength(3);
    expect(new Set(partitions).size).toBe(3);
    expect(partitions.every((partition) => partition !== '' && !partition.startsWith('persist:'))).toBe(true);
  });

  it.each([
    ['the origin', 'https://results.example.test'],
    ['the origin URL', 'https://results.example.test/'],
    ['the host and default port', 'results.example.test:443'],
  ])('offers the enrolled client certificate to %s', async (_case, requested) => {
    await configure(enrolled);
    await openPublicationWindow(parentWindow());
    const window = electron.state.windows[0] as unknown as MockWindow;
    const select = vi.fn();
    const event = { preventDefault: vi.fn() };
    const certificates = [{ data: 'invalid' }, { data: 'OTHER' }, { data: FINGERPRINT.toUpperCase() }];
    window.webContents.emit('select-client-certificate', event, requested, certificates, select);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(select).toHaveBeenCalledExactlyOnceWith({ data: FINGERPRINT.toUpperCase() });
  });

  it.each([
    ['another host', 'other.example.test:8443', [{ data: FINGERPRINT.toUpperCase() }]],
    ['another port', 'results.example.test:443', [{ data: FINGERPRINT.toUpperCase() }]],
    ['a different fingerprint', 'results.example.test:8443', [{ data: 'OTHER' }]],
    ['an empty certificate list', 'results.example.test:8443', []],
  ])('closes only the viewer without selecting a certificate for %s', async (_case, requested, certificates) => {
    await configure({ ...enrolled, origin: 'https://results.example.test:8443' });
    const parent = parentWindow();
    await openPublicationWindow(parent);
    const window = electron.state.windows[0] as unknown as MockWindow;
    const select = vi.fn();
    const event = { preventDefault: vi.fn() };
    window.webContents.emit('select-client-certificate', event, requested, certificates, select);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(window.destroy).not.toHaveBeenCalled();
    await setImmediate();
    expect(select).not.toHaveBeenCalled();
    expect(window.destroy).toHaveBeenCalledOnce();
    expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      parent,
      expect.objectContaining({ type: 'error', message: expect.stringContaining('viewer certificate') }),
    );
  });

  it('prevents a second selection and reports a cancelled load only once', async () => {
    await configure(enrolled);
    const select = vi.fn();
    const event = { preventDefault: vi.fn() };
    electron.state.loadURL = async () => {
      const { webContents } = electron.state.windows[0] as unknown as MockWindow;
      webContents.emit('select-client-certificate', event, enrolled.origin, [], select);
      webContents.emit(
        'select-client-certificate',
        event,
        enrolled.origin,
        [{ data: FINGERPRINT.toUpperCase() }],
        select,
      );
      throw new Error('net::ERR_ABORTED');
    };
    await openPublicationWindow(parentWindow());
    await setImmediate();
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(select).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      expect.objectContaining({ message: expect.stringContaining('viewer certificate') }),
    );
  });

  it('leaves an already closed viewer alone after a refused selection', async () => {
    await configure(enrolled);
    await openPublicationWindow(parentWindow());
    const window = electron.state.windows[0] as unknown as MockWindow;
    window.webContents.emit('select-client-certificate', { preventDefault: vi.fn() }, enrolled.origin, [], vi.fn());
    window.close();
    await setImmediate();
    expect(window.destroy).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('tolerates the role quitting while the failure dialog opens', async () => {
    await configure(enrolled);
    vi.mocked(dialog.showMessageBox).mockRejectedValueOnce(new Error('parent closed'));
    await openPublicationWindow(parentWindow());
    const window = electron.state.windows[0] as unknown as MockWindow;
    window.webContents.emit('select-client-certificate', { preventDefault: vi.fn() }, enrolled.origin, [], vi.fn());
    await setImmediate();
    expect(window.destroy).toHaveBeenCalledOnce();
    expect(dialog.showMessageBox).toHaveBeenCalledOnce();
  });

  it('closes the viewer and reports a page that fails to load', async () => {
    await configure(enrolled);
    electron.state.loadURL = () => Promise.reject(new Error('net::ERR_CERT_AUTHORITY_INVALID'));
    const parent = parentWindow();
    await openPublicationWindow(parent);
    const window = electron.state.windows[0] as unknown as MockWindow;
    expect(window.close).toHaveBeenCalledOnce();
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      parent,
      expect.objectContaining({ message: 'net::ERR_CERT_AUTHORITY_INVALID' }),
    );
  });

  it('reports a non-error failure without a dialog once both windows are gone', async () => {
    await configure(enrolled);
    let parentOpen = true;
    electron.state.loadURL = () => {
      const window = electron.state.windows[0] as unknown as MockWindow;
      window.destroyed = true;
      parentOpen = false;
      return Promise.reject('closed');
    };
    await openPublicationWindow(parentWindow(() => !parentOpen));
    const window = electron.state.windows[0] as unknown as MockWindow;
    expect(window.close).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it('shows a non-error failure as text', async () => {
    await configure(enrolled);
    electron.state.loadURL = () => Promise.reject('aborted');
    const parent = parentWindow();
    await openPublicationWindow(parent);
    expect(dialog.showMessageBox).toHaveBeenCalledWith(parent, expect.objectContaining({ message: 'aborted' }));
  });
});
