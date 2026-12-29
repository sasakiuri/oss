// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { requestVista, type VistaServer } from '@sasakiuri/saika-protocol/vista-node';
import { afterEach, expect, it, vi } from 'vitest';

import { AtomicStore } from '../src/main/AtomicStore';
import { DocumentSchema, newDocument } from '../src/main/document';
import { linuxAutostartEntry } from '../src/main/linuxAutostart';
import { setLoginStart } from '../src/main/loginStart';
import { VistaApplication } from '../src/main/VistaApplication';
import { publicationLabel } from '../src/renderer/viewModel';

import {
  afterTest,
  cleanUp,
  desktopPort,
  stopScheduling,
  pollOnce,
  tickOnce,
  pausePolling,
  secret,
  sourceServer,
  startApplication,
  temporaryDirectory,
} from './applicationFixtures';
import { publishedSnapshot, screenConfig, snapshot } from './fixtures';

vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => '/opt/saika-vista' } }));

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await cleanUp();
});
const start = (port = desktopPort()) => startApplication('vista-app-', port);
async function source(
  current: (subjectId: string) => Promise<ReturnType<typeof snapshot>> = async () => snapshot(),
  kind: 'lane' | 'director' = 'lane',
  subjects = ['session-one'],
): Promise<VistaServer> {
  const server = await sourceServer({ secret, kind, subjects, current });
  afterTest(() => server.close());
  return server;
}

it.skipIf(process.platform !== 'linux')(
  'refreshes saved login startup to the updated AppImage on restart',
  async () => {
    const directory = await temporaryDirectory('vista-login-update-');
    vi.stubEnv('XDG_CONFIG_HOME', join(directory, 'config'));
    const launcher = join(directory, 'config', 'autostart', 'saika-vista.desktop');
    const previousExecutable = join(directory, 'Saika-Vista-0.2.0.AppImage');
    const updatedExecutable = join(directory, 'Saika-Vista-0.3.0.AppImage');
    await new AtomicStore(join(directory, 'vista.json'), DocumentSchema).write({
      ...newDocument(),
      loginStart: true,
      screens: [screenConfig()],
    });
    const port = desktopPort();
    port.loginStart = setLoginStart;
    let app: VistaApplication | null = null;
    afterTest(async () => app?.stop());

    vi.stubEnv('APPIMAGE', previousExecutable);
    app = await VistaApplication.start(directory, port);
    expect(await readFile(launcher, 'utf8')).toBe(linuxAutostartEntry(previousExecutable));
    await app.stop();
    app = null;

    vi.stubEnv('APPIMAGE', updatedExecutable);
    app = await VistaApplication.start(directory, port);
    expect(await readFile(launcher, 'utf8')).toBe(linuxAutostartEntry(updatedExecutable));
    expect(port.open).toHaveBeenCalledTimes(2);
    expect(app.view().loginStart).toBe(true);
    expect(app.view().error).toBeNull();
  },
);

it('restores displays and source reception while reporting a failed login startup registration until retry', async () => {
  const directory = await temporaryDirectory('vista-login-restore-');
  await new AtomicStore(join(directory, 'vista.json'), DocumentSchema).write({
    ...newDocument(),
    loginStart: true,
    screens: [screenConfig()],
    snapshots: [{ snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null }],
  });
  const server = await source();
  const port = desktopPort();
  port.loginStart = vi.fn().mockRejectedValueOnce(new Error('Access denied')).mockResolvedValue(undefined);
  const app = await VistaApplication.start(directory, port);
  afterTest(() => app.stop());
  expect(port.open).toHaveBeenCalledWith(screenConfig());
  expect(port.loginStart).toHaveBeenCalledWith(true);
  expect(app.state.audience('screen-one').entries[0]?.state).toBe('saved');
  expect(app.view().error).toContain('Could not restore login startup: Access denied');
  expect(app.view().loginStart).toBe(true);
  expect(app.state.persistenceError).toBeNull();

  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await vi.waitFor(() => expect(app.view().snapshots[0]?.state).toBe('live'));
  expect(app.view().error).toContain('Could not restore login startup: Access denied');
  await app.command({ type: 'setLoginStart', enabled: true });
  expect(app.view().error).toBeNull();
  expect(app.view().loginStart).toBe(true);
});

it.each(['openScreen', 'removeScreen'] as const)(
  'reports a screen that could not open at startup until %s succeeds',
  async (type) => {
    const directory = await temporaryDirectory('vista-startup-open-');
    const config = screenConfig();
    await new AtomicStore(join(directory, 'vista.json'), DocumentSchema).write({ ...newDocument(), screens: [config] });
    const missing = 'The saved monitor is not connected. Select the replacement monitor explicitly.';
    const port = desktopPort();
    vi.mocked(port.open).mockImplementationOnce(() => {
      throw new Error(missing);
    });
    const app = await VistaApplication.start(directory, port);
    afterTest(() => app.stop());
    await pausePolling(app);
    expect(app.view().error).toBe(missing);

    await app.command(
      type === 'openScreen'
        ? { type, screenId: config.id }
        : { type, nodeId: app.identity.sourceId, screenId: config.id },
    );

    expect(app.view().error).toBeNull();
  },
);

it('reports a remote release that could not finish until the listener restarts', async () => {
  const display = await start();
  await pausePolling(display);
  const endpoint = `http://127.0.0.1:${display.state.document.port}`;
  const owner = { controllerId: 'old-controller', controllerGeneration: 1 };
  const id = display.identity.sourceId;
  const oldSecret = display.view().pairingSecret;
  await requestVista(endpoint, oldSecret, 'POST', '/vista/v1/display/register', owner, id);
  const write = AtomicStore.prototype.write;
  let failRelease = true;
  const releaseStates: (string | null)[] = [];
  vi.spyOn(AtomicStore.prototype, 'write').mockImplementation(async function (this: AtomicStore<unknown>, value) {
    const document = DocumentSchema.parse(value);
    if (failRelease && document.id === id && !document.controller && !document.releasing) {
      releaseStates.push(display.view().controllerRelease);
      throw new Error('Disk full');
    }
    return write.call(this, value);
  });

  await requestVista(endpoint, oldSecret, 'POST', '/vista/v1/display/release', owner, id);
  await vi.waitFor(() => expect(display.view().error).toBe('Disk full'));
  expect(display.view().controllerRelease).toBe('failed');
  expect(display.view().endpoints).toEqual([]);

  await expect(display.command({ type: 'revokeController' })).rejects.toThrow('Disk full');
  expect(releaseStates).toEqual(['pending', 'failed']);
  expect(display.view().endpoints).toEqual([]);
  expect(display.view().error).toBe('Disk full');
  expect(display.view().pairingSecret).toBe(oldSecret);

  failRelease = false;
  await display.command({ type: 'revokeController' });

  expect(display.view().error).toBeNull();
  expect(display.view().endpoints).toContain(endpoint);
  expect(display.view().controllerRelease).toBeNull();
  expect(display.view().pairingSecret).not.toBe(oldSecret);
});

it.each(['start', 'response'])('reports a poll %s failure until that poll succeeds', async (phase) => {
  const server = await source();
  const app = await start();
  const scheduled = await pausePolling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  const poll = vi.spyOn(scheduled.sources, 'poll');
  const error = new Error('Unexpected poll failure');
  if (phase === 'start') {
    poll.mockImplementationOnce(() => {
      throw error;
    });
  } else poll.mockRejectedValueOnce(error);
  const round = () => pollOnce(app);

  await round();
  expect(app.view().error).toBe('Unexpected poll failure');

  await round();
  expect(app.view().error).toBeNull();
});

it('retires a disconnected source failure on the next round without polling it again', async () => {
  const server = await source();
  const app = await start();
  const scheduled = await pausePolling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  const poll = vi.spyOn(scheduled.sources, 'poll').mockRejectedValue(new Error('Source unavailable'));
  await pollOnce(app);
  expect(app.view().error).toBe('Source unavailable');

  await app.command({ type: 'removeSource', id: 'lane-one' });
  await pollOnce(app);
  expect(poll).toHaveBeenCalledOnce();
  expect(app.view().error).toBeNull();
});

it('leaves OS login startup alone when the saved setting is disabled', async () => {
  const port = desktopPort();
  port.loginStart = vi.fn();
  const app = await start(port);
  expect(app.view().loginStart).toBe(false);
  expect(port.loginStart).not.toHaveBeenCalled();
});

it.each([false, true])(
  'stops after a rejected setting and preserves an actual write failure (storageFailure=%s)',
  async (storageFailure) => {
    const directory = await temporaryDirectory('vista-stop-validation-');
    const app = await VistaApplication.start(directory, desktopPort());
    await pausePolling(app);
    const config = { ...screenConfig(), selections: [] };
    if (storageFailure) {
      vi.spyOn(AtomicStore.prototype, 'write').mockRejectedValueOnce(new Error('Disk full'));
    }
    const preparation = storageFailure
      ? await Promise.allSettled([app.command({ type: 'apply', nodeId: app.identity.sourceId, config })])
      : [];
    const diskFailure = { status: 'rejected', reason: expect.objectContaining({ message: 'Disk full' }) };
    expect(preparation).toMatchObject(storageFailure ? [diskFailure] : []);
    await expect(
      app.command({ type: 'apply', nodeId: app.identity.sourceId, config: { ...config, monitorId: 'disconnected' } }),
    ).rejects.toThrow('The selected monitor is not connected');
    expect(app.state.document.screens).toEqual([]);
    expect(await Promise.allSettled([app.stop()])).toMatchObject([
      storageFailure ? diskFailure : { status: 'fulfilled', value: undefined },
    ]);
  },
);

it.each(['monitors', 'changed'] as const)(
  'keeps the committed login setting and retries a failed %s notification',
  async (failure) => {
    const directory = await temporaryDirectory('vista-login-notification-');
    const port = desktopPort({ loginStart: vi.fn(async () => undefined) });
    const app = await VistaApplication.start(directory, port);
    afterTest(() => app.stop());
    await pausePolling(app);
    const monitors = port.monitors;
    const changed = vi.fn();
    const fail = (): never => {
      throw new Error('Display notification failed');
    };
    port.changed = changed;
    if (failure === 'monitors') port.monitors = fail;
    else port.changed = fail;
    await expect(app.command({ type: 'setLoginStart', enabled: true })).resolves.toBeUndefined();
    expect(port.loginStart).toHaveBeenCalledExactlyOnceWith(true);
    expect(app.state.document.loginStart).toBe(true);
    expect(JSON.parse(await readFile(join(directory, 'vista.json'), 'utf8')).loginStart).toBe(true);
    port.monitors = monitors;
    port.changed = changed;
    expect(app.view().error).toBe('Display notification failed');
    await pollOnce(app);
    expect(changed).toHaveBeenCalledOnce();
    expect(app.view().error).toBeNull();
  },
);

it.each([false, true])('restores OS login startup after a save failure (previous=%s)', async (previous) => {
  const directory = await temporaryDirectory('vista-login-');
  let osEnabled = false;
  const port = desktopPort();
  port.loginStart = vi.fn(async (enabled) => {
    osEnabled = enabled;
  });
  const app = await VistaApplication.start(directory, port);
  afterTest(() => app.stop());
  await pausePolling(app);
  await app.command({ type: 'setLoginStart', enabled: previous });
  vi.mocked(port.loginStart).mockClear();
  const write = vi.spyOn(AtomicStore.prototype, 'write').mockRejectedValueOnce(new Error('Disk full'));

  await expect(app.command({ type: 'setLoginStart', enabled: !previous })).rejects.toThrow(
    'Could not save login startup: Disk full. The previous setting was restored.',
  );
  expect(port.loginStart).toHaveBeenNthCalledWith(1, !previous);
  expect(port.loginStart).toHaveBeenNthCalledWith(2, previous);
  expect(osEnabled).toBe(previous);
  expect(app.view().loginStart).toBe(previous);
  expect(JSON.parse(await readFile(join(directory, 'vista.json'), 'utf8')).loginStart).toBe(previous);

  write.mockRestore();
  await app.command({ type: 'setLoginStart', enabled: !previous });
  expect(osEnabled).toBe(!previous);
  expect(app.view().loginStart).toBe(!previous);
  expect(JSON.parse(await readFile(join(directory, 'vista.json'), 'utf8')).loginStart).toBe(!previous);
});

it('reports both the save failure and an OS login startup restoration failure', async () => {
  const port = desktopPort();
  port.loginStart = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Access denied'));
  const app = await start(port);
  await pausePolling(app);
  vi.spyOn(AtomicStore.prototype, 'write').mockRejectedValueOnce(new Error('Disk full'));

  await expect(app.command({ type: 'setLoginStart', enabled: true })).rejects.toThrow(
    'Could not save login startup: Disk full. Could not restore the previous operating system setting: Access denied. Check login startup in your system settings.',
  );
  expect(app.view().loginStart).toBe(false);
  expect(port.loginStart).toHaveBeenNthCalledWith(2, false);
  await app.command({ type: 'setLoginStart', enabled: false });
});

it('keeps saved login startup unchanged when the OS rejects the change', async () => {
  const port = desktopPort();
  port.loginStart = vi.fn().mockRejectedValue(new Error('OS setting rejected'));
  const app = await start(port);
  await pausePolling(app);
  const write = vi.spyOn(AtomicStore.prototype, 'write');

  await expect(app.command({ type: 'setLoginStart', enabled: true })).rejects.toThrow('OS setting rejected');
  expect(write).not.toHaveBeenCalled();
  expect(app.view().loginStart).toBe(false);
  expect(port.loginStart).toHaveBeenCalledTimes(1);
});

it('connects without a broker, restores complete history and separates persisted settings from rendering', async () => {
  const server = await source();
  const app = await start();
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await app.command({ type: 'apply', nodeId: app.identity.sourceId, config: screenConfig() });
  await vi.waitFor(() => expect(app.view().snapshots[0]?.state).toBe('live'));
  expect(app.view().local.screens[0]?.appliedRevision).toBe(1);
  expect(app.view().local.screens[0]?.renderedRevision).toBeNull();
  expect(app.state.audience('screen-one').entries[0]?.snapshot.participants[0]?.shots).toHaveLength(1);
  await expect(
    app.command({ type: 'apply', nodeId: app.identity.sourceId, config: { ...screenConfig(2), view: 'ranking' } }),
  ).rejects.toThrow('Director');
});

it('validates acquired history and rejects conflicting revisions before replacing the saved subject', async () => {
  const current = snapshot();
  const server = await source(async () => ({ ...current, extra: 'ignored' }));
  const app = await start();
  await pausePolling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  const inspect = () => app.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
  await inspect();
  const saved = app.state.document.snapshots;
  expect(app.view().snapshots[0]?.snapshot).toStrictEqual(current);
  const shots = current.participants[0]!.shots;
  shots.push({ ...shots[0]! });
  await expect(inspect()).rejects.toThrow('Duplicate shot');
  shots.pop();
  shots[0]!.x = 4;
  await expect(inspect()).rejects.toThrow('Conflicting data');
  expect(app.state.document.snapshots).toBe(saved);
  current.revision++;
  await inspect();
  expect(app.state.document.snapshots).toEqual([expect.objectContaining({ snapshot: current })]);
});

it('restores screens and continues source updates when its saved port is occupied, then recovers on that port', async () => {
  let revision = 1;
  const server = await source(async () => ({ ...snapshot(revision), finished: true }));
  const directory = await temporaryDirectory('vista-listener-');
  const occupied = createServer();
  afterTest(
    () =>
      new Promise<void>((resolve, reject) => {
        if (!occupied.listening) resolve();
        else occupied.close((error) => (error ? reject(error) : resolve()));
      }),
  );
  let application: VistaApplication | null = null;
  afterTest(async () => application?.stop());
  application = await VistaApplication.start(directory, desktopPort());
  await application.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await application.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
  await application.command({ type: 'apply', nodeId: application.identity.sourceId, config: screenConfig() });
  const savedPort = application.state.document.port;
  const savedSecret = application.view().pairingSecret;
  await application.stop();
  application = null;
  await new Promise<void>((resolve, reject) => {
    occupied.once('error', reject);
    occupied.listen(savedPort, '0.0.0.0', resolve);
  });

  const restoredDesktop = desktopPort();
  application = await VistaApplication.start(directory, restoredDesktop);
  expect(restoredDesktop.open).toHaveBeenCalledWith(screenConfig());
  expect(application.state.audience('screen-one').entries[0]).toMatchObject({
    state: 'saved',
    snapshot: { revision: 1, finished: true },
  });
  expect(application.view()).toMatchObject({
    endpoints: [],
    pairingSecret: savedSecret,
    error: expect.stringContaining(`TCP port ${savedPort}`),
  });
  expect(application.view().error).toContain('EADDRINUSE');
  expect(application.state.document.port).toBe(savedPort);
  revision = 2;
  await vi.waitFor(() => expect(application!.view().snapshots[0]?.snapshot.revision).toBe(2));
  expect(application.view().sources[0]?.state).toBe('connected');
  expect(JSON.parse(await readFile(join(directory, 'vista.json'), 'utf8')).port).toBe(savedPort);

  await application.stop();
  application = null;
  await new Promise<void>((resolve, reject) => occupied.close((error) => (error ? reject(error) : resolve())));
  const recoveredDesktop = desktopPort();
  application = await VistaApplication.start(directory, recoveredDesktop);
  expect(recoveredDesktop.open).toHaveBeenCalledWith(screenConfig());
  expect(application.view().error).toBeNull();
  expect(application.state.document.port).toBe(savedPort);
  const endpoint = `http://127.0.0.1:${savedPort}`;
  expect(application.view().endpoints).toContain(endpoint);
  await expect(
    requestVista(endpoint, savedSecret, 'GET', '/vista/v1/display/state', undefined, application.identity.sourceId),
  ).resolves.toMatchObject({ identity: application.identity });
});

it('keeps saved remote screens visible when the first connection after restart fails', async () => {
  const unavailable = createServer();
  await new Promise<void>((resolve) => unavailable.listen(0, '127.0.0.1', resolve));
  const address = unavailable.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP port');
  const endpoint = `http://127.0.0.1:${address.port}`;
  await new Promise<void>((resolve, reject) => unavailable.close((error) => (error ? reject(error) : resolve())));
  const directory = await temporaryDirectory('vista-offline-peer-');
  const config = screenConfig();
  await new AtomicStore(join(directory, 'vista.json'), DocumentSchema).write({
    ...newDocument(),
    peers: [{ id: 'saved-display', endpoint, secret, desired: [config] }],
  });
  const app = await VistaApplication.start(directory, desktopPort());
  afterTest(() => app.stop());
  const scheduled = await pausePolling(app);
  expect(app.view().peers[0]!.node?.screens[0]!.config).toEqual(config);

  await scheduled.peers.sync('saved-display');

  const peer = app.view().peers[0]!;
  expect(peer.error).toBeTruthy();
  expect(peer.node?.screens).toEqual([
    {
      config,
      appliedRevision: null,
      renderedRevision: null,
      renderAlive: false,
      monitorAvailable: false,
      error: peer.error,
    },
  ]);
  expect(app.state.document.peers[0]!.desired).toEqual([config]);
});

it('keeps invalid pairing authority fatal instead of treating it as an unavailable listener', async () => {
  const directory = await temporaryDirectory('vista-authority-');
  const invalid = { ...newDocument(), secret: 'a'.repeat(257), screens: [screenConfig()] };
  const path = join(directory, 'vista.json');
  expect(() => new AtomicStore(path, DocumentSchema).write(invalid)).toThrow();
  // Older releases could persist an invalid authority. Refuse it without replacing the existing document.
  await writeFile(path, JSON.stringify(invalid));
  const port = desktopPort();
  await expect(VistaApplication.start(directory, port)).rejects.toThrow('Saved Vista data is invalid');
  expect(await readFile(path, 'utf8')).toBe(JSON.stringify(invalid));
  expect(port.open).not.toHaveBeenCalled();
});

it('keeps failure to persist an allocated listener port fatal', async () => {
  const directory = await temporaryDirectory('vista-port-storage-');
  const store = new AtomicStore(join(directory, 'vista.json'), DocumentSchema);
  await store.write({ ...newDocument(), screens: [screenConfig()] });
  const write = AtomicStore.prototype.write;
  vi.spyOn(AtomicStore.prototype, 'write').mockImplementation(function (this: AtomicStore<unknown>, value) {
    if (DocumentSchema.parse(value).port > 0) return Promise.reject(new Error('Disk full'));
    return write.call(this, value);
  });
  const port = desktopPort();
  await expect(VistaApplication.start(directory, port)).rejects.toThrow('Disk full');
  expect(port.open).not.toHaveBeenCalled();
  expect(JSON.parse(await readFile(join(directory, 'vista.json'), 'utf8')).port).toBe(0);
});

it.each(['stale', 'incomplete'] as const)(
  'isolates a Director participant with %s data from healthy lanes',
  async (fault) => {
    const current = snapshot();
    const healthy = current.participants[0]!;
    current.participants.push({
      ...healthy,
      id: 'athlete-two',
      laneId: 'lane-two',
      dataState: fault === 'stale' ? 'stale' : 'live',
      historyComplete: fault !== 'incomplete',
    });
    const server = await source(async () => current, 'director');
    const app = await start();
    await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
    await app.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
    expect(app.view().snapshots[0]?.state).toBe('live');
    expect(app.view().snapshots[0]?.snapshot.participants).toEqual(current.participants);
  },
);

it('does not pair a display that reports a different PC in its registration response', async () => {
  const controller = await start();
  const display = await start();
  const endpoint = display.view().endpoints.find((value) => value.includes('127.0.0.1'))!;
  const connect = () => controller.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
  const readNode = display.node.bind(display);
  const report = vi.spyOn(display, 'node').mockImplementation(() => {
    const node = readNode();
    return node.controllerId ? { ...node, identity: { ...node.identity, sourceId: 'different-display' } } : node;
  });
  await expect(connect()).rejects.toThrow('display PC reported');
  expect(controller.state.document.peers).toHaveLength(0);
  report.mockRestore();
  await connect();
  expect(controller.view().peers[0]?.node?.identity.sourceId).toBe(display.identity.sourceId);
});

it('centrally applies remote screens, transfers saved data, and rejects old secrets after revocation', async () => {
  const server = await source();
  const controller = await start();
  const display = await start();
  const endpoint = display.view().endpoints.find((value) => value.includes('127.0.0.1'))!;
  const oldSecret = display.view().pairingSecret;
  await controller.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await controller.command({ type: 'connectPeer', endpoint, secret: oldSecret });
  await controller.command({ type: 'apply', nodeId: display.identity.sourceId, config: screenConfig() });
  await vi.waitFor(() => expect(display.state.audience('screen-one').entries[0]?.state).toBe('live'), {
    timeout: 5000,
  });
  await controller.command({
    type: 'apply',
    nodeId: display.identity.sourceId,
    config: { ...screenConfig(2), standby: true },
  });
  expect(display.state.audience('screen-one').config.standby).toBe(true);
  await controller.command({ type: 'identify', nodeId: display.identity.sourceId, screenId: 'screen-one' });
  expect(display.state.audience('screen-one').identifyUntil).toBeGreaterThan(Date.now());
  await display.command({ type: 'revokeController' });
  await expect(
    requestVista(
      endpoint,
      oldSecret,
      'POST',
      '/vista/v1/display/identify',
      {
        controllerId: controller.identity.sourceId,
        controllerGeneration: controller.state.document.generation,
        screenId: 'screen-one',
      },
      display.identity.sourceId,
    ),
  ).rejects.toThrow();
  expect(display.view().local.controllerId).toBeNull();
});

it('does not forward a future receipt as confirmed publication after a controller clock setback', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const controller = await start();
  const scheduled = await pausePolling(controller);
  const display = await start();
  const nodeId = display.identity.sourceId;
  const entry = { snapshot: publishedSnapshot(), state: 'live' as const, receivedAt: Date.now(), error: null };
  await controller.state.updateEntry(entry);
  await controller.command({
    type: 'connectPeer',
    endpoint: `http://127.0.0.1:${display.state.document.port}`,
    secret: display.view().pairingSecret,
  });
  await controller.command({ type: 'apply', nodeId, config: screenConfig() });
  expect(publicationLabel(display.view().snapshots[0]!)).toContain('Official');
  vi.setSystemTime(entry.receivedAt - 2000);
  await scheduled.peers.sync(nodeId);
  expect(publicationLabel(controller.view().snapshots[0]!)).toContain('publication unconfirmed');
  expect(publicationLabel(display.view().snapshots[0]!)).toContain('publication unconfirmed');
  vi.setSystemTime(entry.receivedAt + 1000);
  await scheduled.peers.sync(nodeId);
  expect(publicationLabel(display.view().snapshots[0]!)).toContain('publication unconfirmed');
  await controller.state.updateEntry({ ...entry, receivedAt: Date.now() });
  await scheduled.peers.sync(nodeId);
  expect(publicationLabel(display.view().snapshots[0]!)).toContain('Official');

  // If a poll refreshes the same revision before the next sync, the frame
  // signature stays live. The previous heartbeat must not delay this update.
  vi.setSystemTime(entry.receivedAt - 10_000);
  await controller.state.updateEntry({ ...entry, receivedAt: Date.now() });
  await scheduled.peers.sync(nodeId);
  expect(display.view().snapshots[0]).toMatchObject({ state: 'live', receivedAt: Date.now() });
});

it.each([2, 7])('keeps conflicting display settings at v%i after restoring a controller backup', async (revision) => {
  const controller = await start();
  await pausePolling(controller);
  const display = await start(desktopPort({ status: () => ({ revision, alive: true }) }));
  const nodeId = display.identity.sourceId;
  const config = { ...screenConfig(), selections: [], standby: true };
  await display.command({ type: 'apply', nodeId, config });
  await controller.command({
    type: 'connectPeer',
    endpoint: `http://127.0.0.1:${display.state.document.port}`,
    secret: display.view().pairingSecret,
  });
  // The display kept settings absent from the controller backup.
  await display.state.apply({ ...config, revision, standby: false }, display.node().monitors, {
    controllerId: controller.identity.sourceId,
    controllerGeneration: controller.state.document.generation,
  });
  const desired = { ...config, revision: 2, name: 'East stand' };
  await expect(controller.command({ type: 'apply', nodeId, config: desired })).rejects.toThrow(/conflict/i);
  expect(controller.view().peers[0]!.node!.screens[0]).toMatchObject({
    config: desired,
    appliedRevision: null,
    conflictingRevision: revision,
    renderAlive: false,
    error: expect.stringMatching(/conflict/i),
  });
  expect(display.state.audience(config.id).config.standby).toBe(false);
  await controller.command({ type: 'apply', nodeId, config: { ...desired, revision: revision + 1 } });
  expect(display.state.audience(config.id).config.standby).toBe(true);
  const updated = controller.view().peers[0]!.node!.screens[0];
  expect(updated).toMatchObject({ appliedRevision: revision + 1, error: null });
  expect(updated).not.toHaveProperty('conflictingRevision');
});

it('isolates a replacement controller cache conflict and restores healthy remote updates after restart', async () => {
  const controller = await start();
  const scheduled = await pausePolling(controller);
  const directory = await temporaryDirectory('vista-replacement-cache-');
  const first = screenConfig();
  const second = {
    ...screenConfig(),
    id: 'screen-two',
    monitorId: 'monitor-two',
    selections: [{ ...first.selections[0]!, sourceId: 'lane-two', subjectId: 'session-two' }],
  };
  const entry = (revision: number, healthy = false) => ({
    snapshot: {
      ...snapshot(revision),
      ...(healthy ? { sourceId: 'lane-two', subjectId: 'session-two' } : {}),
    },
    state: 'saved' as const,
    receivedAt: Date.now(),
    error: null,
  });
  const store = new AtomicStore(join(directory, 'vista.json'), DocumentSchema);
  await store.write({ ...newDocument(), screens: [first, second], snapshots: [entry(5), entry(1, true)] });
  const displayPort = desktopPort();
  displayPort.monitors = () => [
    { id: 'monitor-one', name: 'Monitor 1', width: 1920, height: 1080, primary: true },
    { id: 'monitor-two', name: 'Monitor 2', width: 1920, height: 1080, primary: false },
  ];
  let display: VistaApplication | null = await VistaApplication.start(directory, displayPort);
  afterTest(async () => display?.stop());
  // The replacement has an older saved copy of one now-unavailable source.
  await controller.state.updateEntry(entry(1));
  await controller.state.updateEntry({ ...entry(2, true), state: 'live' });
  await controller.command({
    type: 'connectPeer',
    endpoint: `http://127.0.0.1:${display.state.document.port}`,
    secret: display.view().pairingSecret,
  });
  await scheduled.peers.sync(display.identity.sourceId);
  expect(display.state.audience(first.id).entries[0]).toMatchObject({
    snapshot: { revision: 5 },
    state: 'stale',
    error: expect.stringContaining('older source snapshot'),
  });
  expect(display.state.audience(second.id).entries[0]).toMatchObject({ snapshot: { revision: 2 }, state: 'live' });
  const remote = controller.view().peers[0]!;
  expect(remote.error).toBeNull();
  expect(remote.node?.screens.find(({ config }) => config.id === first.id)?.error).toContain('older source snapshot');
  expect(remote.node?.screens.find(({ config }) => config.id === second.id)?.error).toBeNull();
  await display.stop();
  display = await VistaApplication.start(directory, displayPort);
  expect(display.state.audience(first.id).entries[0]).toMatchObject({ snapshot: { revision: 5 }, state: 'saved' });
  expect(display.state.audience(second.id).entries[0]).toMatchObject({ snapshot: { revision: 2 }, state: 'saved' });
});

it.each(['stale', 'incomplete'] as const)(
  'reconfirms published competition results independently of %s target histories',
  async (fault) => {
    const current = { ...snapshot(), finished: true };
    current.participants[0]!.dataState = fault === 'stale' ? 'stale' : 'saved';
    current.participants[0]!.historyComplete = fault !== 'incomplete';
    current.ranking = {
      scope: 'Competition',
      kind: 'competition',
      revision: 'official-one',
      state: 'OFFICIAL',
      rows: [{ id: 'athlete-one', rank: 1, name: 'Athlete 1', affiliation: null, total: 610, classification: null }],
    };
    const server = await source(async () => current, 'director');
    const app = await start();
    await pausePolling(app);
    await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
    await app.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
    const confirmed = app.view().snapshots[0]!;
    expect(confirmed.state).toBe('live');
    expect(publicationLabel(confirmed)).toBe('Competition ranking · Official');
    expect(confirmed.snapshot.participants).toEqual(current.participants);
    await app.command({ type: 'removeSource', id: 'lane-one' });
    expect(publicationLabel(app.view().snapshots[0]!)).toContain('publication unconfirmed');
  },
);

it('rejects reciprocal and nested controllers while the original controller keeps acquiring sources', async () => {
  let revision = 1;
  const server = await source(async () => snapshot(revision));
  const controller = await start();
  const display = await start();
  const other = await start();
  await controller.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await controller.command({
    type: 'connectPeer',
    endpoint: `http://127.0.0.1:${display.state.document.port}`,
    secret: display.view().pairingSecret,
  });
  await controller.command({ type: 'apply', nodeId: display.identity.sourceId, config: screenConfig() });
  const controllerEndpoint = `http://127.0.0.1:${controller.state.document.port}`;
  await expect(
    display.command({ type: 'connectPeer', endpoint: controllerEndpoint, secret: controller.view().pairingSecret }),
  ).rejects.toThrow('managed remotely');
  await expect(
    other.command({ type: 'connectPeer', endpoint: controllerEndpoint, secret: controller.view().pairingSecret }),
  ).rejects.toThrow('manages other displays');
  expect(controller.state.document.controller).toBeNull();
  expect(display.state.document.peers).toEqual([]);
  expect(other.state.document.peers).toEqual([]);
  revision = 2;
  await vi.waitFor(() => expect(display.state.audience('screen-one').entries[0]?.snapshot.revision).toBe(2), {
    timeout: 5000,
  });
  expect(controller.view().sources[0]?.state).toBe('connected');
});

it('rechecks controller ownership before persisting an in-flight peer registration', async () => {
  const controller = await start();
  await pausePolling(controller);
  const display = await start();
  const owner = { controllerId: 'new-controller', controllerGeneration: 1 };
  const register = display.state.register.bind(display.state);
  vi.spyOn(display.state, 'register').mockImplementation(async (input, secret) => {
    const result = await register(input, secret);
    await controller.state.register(owner);
    return result;
  });
  await expect(
    controller.command({
      type: 'connectPeer',
      endpoint: `http://127.0.0.1:${display.state.document.port}`,
      secret: display.view().pairingSecret,
    }),
  ).rejects.toThrow('pairing was not saved here. Revoke remote control on that display PC');
  expect(controller.state.document.peers).toEqual([]);
  expect(controller.state.document.controller?.id).toBe(owner.controllerId);
  // A subsequent heartbeat from the accepted owner leaves that ownership intact.
  await controller.state.register(owner);
});

it('stops forwarding saved peers when a restored PC also has a registered controller', async () => {
  const controller = await start();
  const scheduled = await pausePolling(controller);
  const display = await start();
  await controller.state.updateEntry({ snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null });
  await controller.command({
    type: 'connectPeer',
    endpoint: `http://127.0.0.1:${display.state.document.port}`,
    secret: display.view().pairingSecret,
  });
  await controller.command({ type: 'apply', nodeId: display.identity.sourceId, config: screenConfig() });
  const receivedAt = display.state.audience('screen-one').entries[0]!.receivedAt;
  // Older documents may contain a cycle even though new registrations reject it.
  await controller.state.transact((document) => ({
    ...document,
    controller: { id: display.identity.sourceId, generation: display.state.document.generation },
  }));
  vi.spyOn(Date, 'now').mockReturnValue(receivedAt + 6000);
  await scheduled.peers.sync(display.identity.sourceId);
  expect(controller.view().peers[0]?.error).toContain('managed remotely');
  expect(display.state.audience('screen-one').entries[0]).toMatchObject({ receivedAt, state: 'stale' });
});

it.each(['existing', 'new'] as const)(
  'keeps healthy remote screens updating when the %s screen configuration cannot be applied',
  async (target) => {
    let revision = 1;
    const server = await source(async (subjectId) => ({ ...snapshot(revision), subjectId }), 'lane', [
      'session-one',
      'session-two',
    ]);
    const controller = await start();
    const displayPort = desktopPort();
    displayPort.monitors = () => [
      { id: 'monitor-one', name: 'Monitor 1', width: 1920, height: 1080, primary: true },
      { id: 'monitor-two', name: 'Monitor 2', width: 1920, height: 1080, primary: false },
    ];
    displayPort.status = () => ({ revision: 1, alive: true });
    const display = await start(displayPort);
    const scheduled = stopScheduling(controller);
    const endpoint = display.view().endpoints.find((value) => value.includes('127.0.0.1'))!;
    await controller.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
    await controller.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
    await controller.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-two' });
    await controller.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
    await controller.command({ type: 'apply', nodeId: display.identity.sourceId, config: screenConfig() });
    const healthy = {
      ...screenConfig(),
      id: 'screen-two',
      monitorId: 'monitor-two',
      selections: [{ ...screenConfig().selections[0]!, subjectId: 'session-two' }],
    };
    await controller.command({ type: 'apply', nodeId: display.identity.sourceId, config: healthy });
    const failed = {
      ...screenConfig(2),
      id: target === 'existing' ? 'screen-one' : 'screen-three',
      monitorId: 'missing-monitor',
      selections: [{ ...screenConfig().selections[0]!, subjectId: 'session-two' }],
    };
    await expect(
      controller.command({ type: 'apply', nodeId: display.identity.sourceId, config: failed }),
    ).rejects.toThrow('not connected');
    revision = 2;
    await pollOnce(controller);
    await scheduled.peers.sync(display.identity.sourceId);
    expect(display.state.audience(healthy.id).entries[0]?.snapshot.revision).toBe(2);
    expect(display.state.audience('screen-one').entries[0]?.snapshot).toMatchObject({
      subjectId: 'session-one',
      revision: 2,
    });
    const peer = controller.view().peers[0]!;
    expect(peer.error).toBeNull();
    expect(peer.node?.screens.find((screen) => screen.config.id === healthy.id)).toMatchObject({
      renderAlive: true,
      error: null,
    });
    expect(peer.node?.screens.find((screen) => screen.config.id === failed.id)).toMatchObject({
      config: failed,
      appliedRevision: target === 'existing' ? 1 : null,
      error: expect.stringContaining('not connected'),
    });
    await controller.command({
      type: 'apply',
      nodeId: display.identity.sourceId,
      config: { ...healthy, revision: 2, standby: true },
    });
    expect(display.state.audience(healthy.id).config.standby).toBe(true);
  },
);

it('retains the selected finished target when its source is removed', async () => {
  const server = await source(async () => ({ ...snapshot(), finished: true }));
  const app = await start();
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await app.command({ type: 'apply', nodeId: app.identity.sourceId, config: screenConfig() });
  await vi.waitFor(() => expect(app.view().snapshots[0]?.state).toBe('live'));
  await app.command({ type: 'removeSource', id: 'lane-one' });
  expect(app.state.audience('screen-one').entries[0]?.state).toBe('saved');
  expect(app.state.audience('screen-one').entries[0]?.snapshot.participants[0]?.total).toBe(10.2);
  await app.command({ type: 'apply', nodeId: app.identity.sourceId, config: { ...screenConfig(2), standby: true } });
  await app.command({ type: 'apply', nodeId: app.identity.sourceId, config: screenConfig(3) });
  expect(app.state.audience('screen-one').config.standby).toBe(false);
});

it('reports the first received error among selected subjects unless the monitor is disconnected', async () => {
  const app = await start();
  await pausePolling(app);
  const screen = screenConfig();
  const first = screen.selections[0]!;
  const second = { ...first, subjectId: 'session-two' };
  const config = { ...screen, selections: [second, first] };
  await app.state.transact((document) => ({
    ...document,
    screens: [config, { ...config, id: 'other', monitorId: 'disconnected' }],
  }));
  await Promise.all(
    ['unselected', first.subjectId, second.subjectId].map((subjectId) =>
      app.state.updateEntry({
        snapshot: { ...snapshot(), subjectId },
        state: 'stale',
        receivedAt: Date.now(),
        error: `Unavailable: ${subjectId}`,
      }),
    ),
  );
  const read = vi.spyOn(app.state, 'getEntries');
  const view = app.view();
  expect(read).toHaveBeenCalledOnce();
  expect(view.snapshots).toHaveLength(3);
  expect(view.local).toEqual(app.node());
  expect(view.local.screens).toMatchObject([
    { monitorAvailable: true, error: `Unavailable: ${first.subjectId}` },
    { monitorAvailable: false, error: 'The saved monitor is disconnected' },
  ]);
});

it('saves the disconnected source and all its subjects together, leaving other sources live', async () => {
  const subjects = ['session-one', 'session-two'];
  const server = await source(async (subjectId) => ({ ...snapshot(), subjectId }), 'director', subjects);
  const app = await start();
  await pausePolling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  for (const subjectId of subjects) await app.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId });
  await app.state.updateEntry({
    snapshot: { ...snapshot(), sourceId: 'lane-two' },
    state: 'live',
    receivedAt: Date.now(),
    error: null,
  });

  const write = vi.spyOn(AtomicStore.prototype, 'write').mockRejectedValueOnce(new Error('Disk full'));
  await expect(app.command({ type: 'removeSource', id: 'lane-one' })).rejects.toThrow('Disk full');
  expect(app.view().sources).toHaveLength(1);
  expect(app.state.getEntries().map(({ state }) => state)).toEqual(['live', 'live', 'live']);

  write.mockClear();
  await app.command({ type: 'removeSource', id: 'lane-one' });
  expect(write).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ sources: [], snapshots: app.state.getEntries() }),
  );
  expect(app.state.getEntries().map(({ state }) => state)).toEqual(['saved', 'saved', 'live']);
});

it('keeps newly advertised subjects selectable after a failed catalog refresh', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const now = Date.now();
  const subjects = ['session-one'];
  const server = await source(undefined, 'lane', subjects);
  const app = await start();
  stopScheduling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  subjects.push('session-two');
  vi.setSystemTime(now + 6000);
  await pollOnce(app);
  expect(app.view().sources[0]?.catalog?.subjects.map(({ id }) => id)).toEqual(subjects);

  subjects.push('');
  vi.setSystemTime(now + 12000);
  await pollOnce(app);
  const offline = app.view().sources[0];
  expect(offline?.state).toBe('offline');
  expect(offline?.catalog?.subjects.map(({ id }) => id)).toEqual(['session-one', 'session-two']);
  const config = screenConfig();
  const selections = [{ ...config.selections[0]!, subjectId: 'session-two' }];
  await app.command({ type: 'apply', nodeId: app.identity.sourceId, config: { ...config, selections } });
  expect(app.view().local.screens[0]?.config.selections).toEqual(selections);
});

it('polls each selected subject once in screen order and rereads the selections after catalog I/O', async () => {
  const received: string[] = [];
  const server = await source(
    async (subjectId) => {
      received.push(subjectId);
      return { ...snapshot(), subjectId };
    },
    'director',
    ['session-one', 'session-two'],
  );
  const app = await start();
  const scheduled = await pausePolling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  const config = screenConfig();
  const first = config.selections[0]!;
  const second = { ...first, subjectId: 'session-two' };
  await app.command({
    type: 'apply',
    nodeId: app.identity.sourceId,
    config: { ...config, selections: [second, first, second] },
  });
  await pollOnce(app);
  expect(received).toEqual(['session-two', 'session-one']);

  received.length = 0;
  scheduled.sources.lastCatalog.clear();
  await scheduled.sources.poll(app.state.document.sources[0]!, new Set(['session-one']));
  expect(received).toEqual(['session-two', 'session-one']);
});

it('finishes the only source batch without another arrival, including repeated errors and recovery', async () => {
  const subjects = ['session-one', 'session-two'];
  let unavailable = false;
  let revision = 1;
  const server = await source(
    async (subjectId) => {
      if (unavailable) throw new Error('Not available');
      return { ...snapshot(revision), subjectId };
    },
    'director',
    subjects,
  );
  const app = await start();
  const scheduled = await pausePolling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  const poll = () => scheduled.sources.poll(app.state.document.sources[0]!, new Set(subjects));
  const writes = vi.spyOn(AtomicStore.prototype, 'write');
  // Network and disk I/O complete normally, but the arrival timer never fires.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await poll();
  expect(writes).toHaveBeenCalledOnce();
  const live = app.state.getEntries();
  expect(live.map(({ state }) => state)).toEqual(['live', 'live']);

  unavailable = true;
  await poll();
  const stale = app.state.getEntries();
  expect(stale.map(({ state }) => state)).toEqual(['stale', 'stale']);
  expect(stale.map(({ receivedAt }) => receivedAt)).toEqual(live.map(({ receivedAt }) => receivedAt));
  expect(app.state.document.snapshots).toEqual(stale);
  writes.mockClear();
  await poll();
  expect(writes).not.toHaveBeenCalled();
  expect(app.view().sources[0]?.state).toBe('offline');

  unavailable = false;
  revision++;
  await poll();
  expect(writes).toHaveBeenCalledOnce();
  expect(app.view().sources[0]?.state).toBe('connected');
  expect(app.state.document.snapshots).toMatchObject([
    { state: 'live', snapshot: { revision: 2 } },
    { state: 'live', snapshot: { revision: 2 } },
  ]);
});

it('continues reading during a pending save and isolates a rejected revision from the next subject', async () => {
  const subjects = ['session-one', 'session-two'];
  let revision = 1;
  const read = vi.fn(async (subjectId: string) => {
    const conflict = revision === 2 && subjectId === 'session-one';
    const current = snapshot(conflict ? 1 : revision);
    if (conflict) current.participants[0]!.total = 99;
    return { ...current, subjectId };
  });
  const server = await source(read, 'director', subjects);
  const app = await start();
  const scheduled = await pausePolling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  const poll = () => scheduled.sources.poll(app.state.document.sources[0]!, new Set(subjects));
  const save = app.state.updateEntry.bind(app.state);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(app.state, 'updateEntry').mockImplementationOnce(async (...args) => {
    const saved = await save(...args);
    await gate;
    return saved;
  });
  const first = poll();
  try {
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  } finally {
    release();
    await first;
  }

  revision = 2;
  await poll();
  expect(app.state.getEntries()).toMatchObject([
    {
      state: 'stale',
      snapshot: { subjectId: 'session-one', revision: 1 },
      error: expect.stringContaining('Conflicting'),
    },
    { state: 'live', snapshot: { subjectId: 'session-two', revision: 2 } },
  ]);
  expect(app.view().sources[0]?.state).toBe('offline');
  revision = 3;
  await poll();
  expect(app.state.getEntries().map((entry) => entry.state)).toEqual(['live', 'live']);
  expect(app.view().sources[0]?.state).toBe('connected');
});

it('refreshes a source catalog after an active snapshot request spans its refresh deadline', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const now = Date.now();
  const subjects = ['session-one'];
  let hold = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const server = await source(
    async () => {
      if (hold) {
        entered();
        await gate;
      }
      return snapshot();
    },
    'lane',
    subjects,
  );
  const app = await start();
  stopScheduling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await app.command({ type: 'apply', nodeId: app.identity.sourceId, config: screenConfig() });
  await pollOnce(app);
  hold = true;
  vi.setSystemTime(now + 4000);
  await tickOnce(app);
  try {
    await waiting;
    subjects.push('session-two');
    vi.setSystemTime(now + 6000);
    await tickOnce(app);
    release();
    await pausePolling(app);
    vi.setSystemTime(now + 6200);
    await pollOnce(app);
    expect(app.view().sources[0]?.catalog?.subjects.map(({ id }) => id)).toEqual(subjects);
  } finally {
    release();
    await pausePolling(app);
  }
});

it('ignores a snapshot response that arrives after its source was disconnected', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let hold = false;
  const server = await source(async () => {
    if (!hold) return snapshot();
    entered();
    await gate;
    return snapshot(2);
  });
  const app = await start();
  stopScheduling(app);
  await app.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await app.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
  await app.command({ type: 'apply', nodeId: app.identity.sourceId, config: screenConfig() });
  hold = true;
  const scheduled = await tickOnce(app);
  const pending = [...scheduled.polls.pending()];
  try {
    await waiting;
    await app.command({ type: 'removeSource', id: 'lane-one' });
    release();
    await Promise.all(pending);
    const entry = app.state.audience('screen-one').entries[0];
    expect(entry?.state).toBe('saved');
    expect(entry?.snapshot.revision).toBe(1);
  } finally {
    release();
    await Promise.all(pending);
  }
});

it.each([false, true])(
  'uses the display configuration at registration when pairing after revocation=%s',
  async (revoked) => {
    const controller = await start();
    const display = await start();
    const { peers } = stopScheduling(controller);
    stopScheduling(display);
    const endpoint = display.view().endpoints.find((value) => value.includes('127.0.0.1'))!;
    const nodeId = display.identity.sourceId;
    const config = { ...screenConfig(), selections: [] };
    if (revoked) {
      await controller.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
      await display.command({ type: 'revokeController' });
    } else {
      await display.command({ type: 'apply', nodeId, config });
    }
    const register = display.state.register.bind(display.state);
    vi.spyOn(display.state, 'register').mockImplementationOnce(async (input, secret) => {
      // A local edit after the initial GET is part of the configuration handed to the controller.
      if (revoked) await display.command({ type: 'apply', nodeId, config });
      else await display.command({ type: 'removeScreen', nodeId, screenId: config.id });
      return register(input, secret);
    });
    await controller.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
    const expected = revoked ? [config] : [];
    expect(controller.state.document.peers[0]?.desired).toEqual(expected);
    await peers.sync(nodeId);
    expect(display.state.document.screens).toEqual(expected);
  },
);

it('finishes a pending display delivery before registering a new connection to the same display PC', async () => {
  const controller = await start();
  const display = await start();
  const { peers } = stopScheduling(controller);
  stopScheduling(display);
  const endpoint = display.view().endpoints.find((value) => value.includes('127.0.0.1'))!;
  const secret = display.view().pairingSecret;
  await controller.command({ type: 'connectPeer', endpoint, secret });
  const node = controller.view().peers[0]!.node!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const request = vi
    .spyOn(peers, 'request')
    .mockImplementationOnce(async () => {
      entered();
      await gate;
      throw new Error('Previous connection failed');
    })
    .mockResolvedValueOnce(node);
  const pending = peers.sync(display.identity.sourceId);
  await started;
  const pairing = peers.connect(endpoint, secret);
  // Identifying the display can proceed. Registration must wait for the in-flight push.
  await Promise.resolve();
  try {
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[1]).toBe('GET');
  } finally {
    release();
    await Promise.all([pending, pairing]);
  }
  expect(request).toHaveBeenCalledTimes(3);
  expect(controller.view().peers[0]?.error).toBeNull();
});

it('stops reading a subject after the display confirms its last screen was removed, even if the next sync fails', async () => {
  const read = vi.fn(async () => snapshot());
  const server = await source(read);
  const controller = await start();
  const scheduled = await pausePolling(controller);
  const display = await start();
  await pausePolling(display);
  const endpoint = display.view().endpoints.find((value) => value.includes('127.0.0.1'))!;
  const nodeId = display.identity.sourceId;
  await controller.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  await controller.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
  await controller.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
  await controller.command({ type: 'apply', nodeId, config: screenConfig() });
  read.mockClear();
  await pollOnce(controller);
  expect(read).toHaveBeenCalledOnce();
  await controller.command({ type: 'removeScreen', nodeId, screenId: 'screen-one' });
  expect(display.state.document.screens).toEqual([]);
  const requests = vi.spyOn(scheduled.peers, 'request').mockRejectedValue(new Error('Display offline'));
  read.mockClear();
  await pollOnce(controller);
  await pollOnce(controller);
  expect(requests).toHaveBeenCalledTimes(2);
  expect(read).not.toHaveBeenCalled();
  expect(controller.view().peers[0]?.node?.screens).toEqual([]);
});

it('does not resurrect a removed remote screen when an earlier poll finishes late', async () => {
  const controller = await start();
  const display = await start();
  const scheduledController = stopScheduling(controller);
  const scheduledDisplay = stopScheduling(display);
  const endpoint = display.view().endpoints.find((value) => value.includes('127.0.0.1'))!;
  await controller.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
  await controller.command({
    type: 'apply',
    nodeId: display.identity.sourceId,
    config: { ...screenConfig(), selections: [], standby: true },
  });

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const displayServer = scheduledDisplay.display;
  const handle = displayServer.handle.bind(displayServer);
  let hold = true;
  vi.spyOn(displayServer, 'handle').mockImplementation(async (method, path, body) => {
    if (hold && method === 'POST' && path === '/vista/v1/display/register') {
      hold = false;
      entered();
      await gate;
    }
    return handle(method, path, body);
  });
  const pendingPoll = scheduledController.peers.sync(display.identity.sourceId);
  try {
    await waiting;
    const removal = controller.command({
      type: 'removeScreen',
      nodeId: display.identity.sourceId,
      screenId: 'screen-one',
    });
    // Before the fix removal completes while the earlier registration is held, then that
    // poll sees a missing screen and reapplies its obsolete desired configuration.
    await Promise.race([removal, new Promise<void>((resolve) => setTimeout(resolve, 100))]);
    release();
    await Promise.all([pendingPoll, removal]);
    expect(controller.state.document.peers[0]?.desired).toEqual([]);
    expect(display.state.document.screens).toEqual([]);
  } finally {
    release();
    await pendingPoll;
  }
});

it('does not reopen the display port when shutdown overlaps a local revocation', async () => {
  const display = await start();
  await pausePolling(display);
  const endpoint = `http://127.0.0.1:${display.state.document.port}`;
  const owner = { controllerId: 'old-controller', controllerGeneration: 1 };
  await requestVista(
    endpoint,
    display.view().pairingSecret,
    'POST',
    '/vista/v1/display/register',
    owner,
    display.identity.sourceId,
  );

  let release!: () => void;
  let saving!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writing = new Promise<void>((resolve) => {
    saving = resolve;
  });
  const write = AtomicStore.prototype.write;
  vi.spyOn(AtomicStore.prototype, 'write').mockImplementationOnce(async function (this: AtomicStore<unknown>, value) {
    saving();
    await gate;
    return write.call(this, value);
  });
  const revoke = display.command({ type: 'revokeController' });
  await writing;
  const stop = display.stop();
  release();
  await Promise.all([revoke, stop]);
  expect(display.view().endpoints).toEqual([]);
  await expect(
    requestVista(
      endpoint,
      display.view().pairingSecret,
      'GET',
      '/vista/v1/display/state',
      undefined,
      display.identity.sourceId,
    ),
  ).rejects.toThrow();
});

it.each([false, true])(
  'keeps replacement control after a local revocation overlaps remote release, duplicate=%s',
  async (duplicate) => {
    const display = await start();
    await pausePolling(display);
    const replacement = await start();
    await pausePolling(replacement);
    const endpoint = `http://127.0.0.1:${display.state.document.port}`;
    const oldSecret = display.view().pairingSecret;
    const owner = { controllerId: 'old-controller', controllerGeneration: 1 };
    await requestVista(endpoint, oldSecret, 'POST', '/vista/v1/display/register', owner, display.identity.sourceId);
    let allowWrite!: () => void;
    const gate = new Promise<void>((resolve) => {
      allowWrite = resolve;
    });
    let writeStarted!: () => void;
    const waiting = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    const write = AtomicStore.prototype.write;
    const writeSpy = vi.spyOn(AtomicStore.prototype, 'write').mockImplementation(async function (
      this: AtomicStore<unknown>,
      value,
    ) {
      const document = DocumentSchema.parse(value);
      if (document.id === display.identity.sourceId && document.releasing) {
        writeStarted();
        await gate;
      }
      return write.call(this, value);
    });
    const release = () =>
      requestVista(endpoint, oldSecret, 'POST', '/vista/v1/display/release', owner, display.identity.sourceId).catch(
        () => undefined,
      );
    const releases = [release()];
    let revoke: Promise<void> | undefined;
    try {
      await waiting;
      if (duplicate) releases.push(release());
      revoke = display.command({ type: 'revokeController' });
      // Keep persistence pending while the local command and any duplicate arrive.
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      allowWrite();
      await revoke;
      const replacementSecret = display.view().pairingSecret;
      await replacement.command({ type: 'connectPeer', endpoint, secret: replacementSecret });
      await Promise.all(releases);
      await new Promise<void>((resolve) => setTimeout(resolve, 100));

      expect(display.state.document.controller?.id).toBe(replacement.identity.sourceId);
      expect(display.view().pairingSecret).toBe(replacementSecret);
      await requestVista(
        endpoint,
        replacementSecret,
        'GET',
        '/vista/v1/display/state',
        undefined,
        display.identity.sourceId,
      );
    } finally {
      allowWrite();
      await Promise.allSettled([...releases, revoke]);
      writeSpy.mockRestore();
    }
  },
);

it('keeps the controller reachable when a local revocation cannot be saved', async () => {
  const display = await start();
  await pausePolling(display);
  const endpoint = `http://127.0.0.1:${display.state.document.port}`;
  const oldSecret = display.view().pairingSecret;
  const owner = { controllerId: 'old-controller', controllerGeneration: 1 };
  const state = () =>
    requestVista(endpoint, oldSecret, 'GET', '/vista/v1/display/state', undefined, display.identity.sourceId);
  await requestVista(endpoint, oldSecret, 'POST', '/vista/v1/display/register', owner, display.identity.sourceId);
  vi.spyOn(AtomicStore.prototype, 'write').mockRejectedValueOnce(new Error('Disk full'));

  await expect(display.command({ type: 'revokeController' })).rejects.toThrow('Disk full');

  expect(display.state.document.controller?.id).toBe('old-controller');
  expect(display.view()).toMatchObject({ pairingSecret: oldSecret, error: null });
  expect(display.view().endpoints).toContain(endpoint);
  await expect(state()).resolves.toMatchObject({ controllerId: 'old-controller' });

  await display.command({ type: 'revokeController' });
  expect(display.state.document.controller).toBeNull();
  await expect(state()).rejects.toThrow();
});

it('acknowledges controller release and then rejects the old pairing secret', async () => {
  const controller = await start();
  const display = await start();
  const endpoint = display.view().endpoints.find((value) => value.includes('127.0.0.1'))!;
  const oldSecret = display.view().pairingSecret;
  await controller.command({ type: 'connectPeer', endpoint, secret: oldSecret });
  await controller.command({ type: 'removePeer', id: display.identity.sourceId });
  expect(controller.state.document.peers).toEqual([]);
  expect(display.state.document.controller).toBeNull();
  await expect(
    requestVista(
      endpoint,
      oldSecret,
      'POST',
      '/vista/v1/display/register',
      {
        controllerId: controller.identity.sourceId,
        controllerGeneration: controller.state.document.generation,
      },
      display.identity.sourceId,
    ),
  ).rejects.toThrow();
  await vi.waitFor(() => expect(display.view().pairingSecret).not.toBe(oldSecret));
  await expect(
    requestVista(endpoint, oldSecret, 'GET', '/vista/v1/display/state', undefined, display.identity.sourceId),
  ).rejects.toThrow();
});

it.each([false, true])('repairs pairing without reviving requests from revoked authority=%s', async (revoked) => {
  const controller = await start();
  const scheduled = stopScheduling(controller);
  const directory = await temporaryDirectory('vista-pairing-');
  let display: VistaApplication | null = await VistaApplication.start(directory, desktopPort());
  afterTest(async () => display?.stop());
  const endpoint = `http://127.0.0.1:${display.state.document.port}`;
  const id = display.identity.sourceId;
  const original = { ...screenConfig(), selections: [] };
  await controller.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
  await controller.command({ type: 'apply', nodeId: id, config: original });
  await display.stop();
  display = null;
  const requested = { ...original, revision: 2, standby: true };
  await expect(controller.command({ type: 'apply', nodeId: id, config: requested })).rejects.toThrow();
  expect(controller.state.document.peers[0]?.desired).toEqual([requested]);
  display = await VistaApplication.start(directory, desktopPort());
  if (revoked) await display.command({ type: 'revokeController' });
  await controller.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
  expect(controller.state.document.peers[0]?.desired).toEqual([revoked ? original : requested]);
  await scheduled.peers.sync(id);
  expect(display.state.document.screens).toEqual([revoked ? original : requested]);
});

it.each(['ranking', 'final', 'athlete'] as const)(
  'allows local standby for a saved Director %s screen after revoking remote control',
  async (view) => {
    const server = await source(async () => snapshot(), 'director');
    const controller = await start();
    const display = await start();
    await controller.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
    await controller.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
    await controller.command({
      type: 'connectPeer',
      endpoint: `http://127.0.0.1:${display.state.document.port}`,
      secret: display.view().pairingSecret,
    });
    const config = {
      ...screenConfig(),
      view: view === 'athlete' ? ('targets' as const) : view,
      selections: screenConfig().selections.map((selection) => ({
        ...selection,
        follow: view === 'athlete' ? ('athlete' as const) : ('lane' as const),
      })),
    };
    await controller.command({ type: 'apply', nodeId: display.identity.sourceId, config });
    expect(display.state.audience(config.id).entries).toHaveLength(1);
    await display.command({ type: 'revokeController' });
    await display.command({
      type: 'apply',
      nodeId: display.identity.sourceId,
      config: { ...config, revision: 2, standby: true },
    });
    expect(display.state.audience(config.id).config.standby).toBe(true);
    await display.command({ type: 'apply', nodeId: display.identity.sourceId, config: { ...config, revision: 3 } });
    expect(display.state.audience(config.id).config.standby).toBe(false);
    await expect(
      display.command({
        type: 'apply',
        nodeId: display.identity.sourceId,
        config: { ...config, revision: 4, selections: [{ ...config.selections[0]!, sourceId: 'unconfirmed-source' }] },
      }),
    ).rejects.toThrow();
  },
);

it.each(['missing', 'unfinished', 'finished'] as const)('checks inherited %s data before resuming', async (data) => {
  const hasSavedData = data !== 'missing';
  const canResume = data === 'finished';
  const server = await sourceServer({
    secret,
    kind: 'director',
    current: async () => ({ ...snapshot(), finished: canResume }),
  });
  let serverOpen = true;
  afterTest(async () => {
    if (serverOpen) await server.close();
  });
  const controller = await start();
  stopScheduling(controller);
  const display = await start();
  await controller.command({ type: 'connectSource', endpoint: `http://127.0.0.1:${server.port}`, secret });
  if (hasSavedData)
    await controller.command({ type: 'inspectSubject', sourceId: 'lane-one', subjectId: 'session-one' });
  const endpoint = `http://127.0.0.1:${display.state.document.port}`;
  const oldSecret = display.view().pairingSecret;
  await controller.command({ type: 'connectPeer', endpoint, secret: oldSecret });
  const config = { ...screenConfig(), view: 'ranking' as const };
  await controller.command({ type: 'apply', nodeId: display.identity.sourceId, config });
  await server.close();
  serverOpen = false;
  await controller.command({ type: 'removePeer', id: display.identity.sourceId });
  await vi.waitFor(() => expect(display.view().pairingSecret).not.toBe(oldSecret));

  const replacement = await start();
  await replacement.command({ type: 'connectPeer', endpoint, secret: display.view().pairingSecret });
  expect(replacement.view().sources).toEqual([]);
  expect(replacement.view().snapshots).toEqual([]);
  await replacement.command({
    type: 'apply',
    nodeId: display.identity.sourceId,
    config: { ...config, revision: 2, standby: true },
  });
  expect(display.state.audience(config.id).config.standby).toBe(true);
  expect(display.state.audience(config.id).entries).toHaveLength(hasSavedData ? 1 : 0);
  await expect(
    replacement.command({
      type: 'apply',
      nodeId: replacement.identity.sourceId,
      config: { ...config, revision: 3, standby: true },
    }),
  ).rejects.toThrow('Director');
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
  expect(display.state.audience(config.id).entries[0]?.state).toBe(hasSavedData ? 'stale' : undefined);
  const resume = replacement.command({
    type: 'apply',
    nodeId: display.identity.sourceId,
    config: { ...config, revision: 3 },
  });
  const rejectedResume = {
    status: 'rejected',
    reason: expect.objectContaining({ message: expect.stringContaining('Standby was retained') }),
  };
  expect(await Promise.allSettled([resume])).toMatchObject([canResume ? { status: 'fulfilled' } : rejectedResume]);
  expect(
    display.state
      .audience(config.id)
      .entries.map((entry) => ({ subjectId: entry.snapshot.subjectId, finished: entry.snapshot.finished })),
  ).toEqual(hasSavedData ? [{ subjectId: 'session-one', finished: canResume }] : []);
  expect(display.state.audience(config.id).config.standby).toBe(!canResume);
});

it.each([false, true])('requires a finished snapshot to resume stale local data (finished=%s)', async (finished) => {
  const app = await start();
  await app.state.updateEntry({
    snapshot: { ...snapshot(), finished },
    state: 'stale',
    receivedAt: Date.now() - 10_000,
    error: 'Updates have stopped',
  });
  await app.command({
    type: 'apply',
    nodeId: app.identity.sourceId,
    config: { ...screenConfig(), standby: true },
  });
  const resume = app.command({ type: 'apply', nodeId: app.identity.sourceId, config: screenConfig(2) });
  const rejectedResume = {
    status: 'rejected',
    reason: expect.objectContaining({ message: expect.stringContaining('Standby was retained') }),
  };
  expect(await Promise.allSettled([resume])).toMatchObject([finished ? { status: 'fulfilled' } : rejectedResume]);
  expect(app.state.audience('screen-one').config.standby).toBe(!finished);
});
