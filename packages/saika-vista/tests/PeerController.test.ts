// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { requestVista } from '@sasakiuri/saika-protocol/vista-node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AtomicStore } from '../src/main/AtomicStore';
import { VISTA_DISPLAY_PATH } from '../src/main/displayRequests';
import { DisplayState } from '../src/main/DisplayState';
import { DocumentSchema, newDocument } from '../src/main/document';
import { PeerController } from '../src/main/PeerController';
import type { NodeState } from '../src/shared/model';

import { monitor, screenConfig, snapshot } from './fixtures';

vi.mock('@sasakiuri/saika-protocol/vista-node', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sasakiuri/saika-protocol/vista-node')>();
  return {
    ...actual,
    requestVista: vi.fn(),
  };
});

const mockRequestVista = vi.mocked(requestVista);
const PEER_ID = 'display-pc-1';
const ENDPOINT = 'http://127.0.0.1:7443';
const SECRET = 'a'.repeat(43);

function nodeState(overrides: Partial<NodeState> = {}): NodeState {
  return {
    identity: {
      protocolVersion: 1,
      sourceId: PEER_ID,
      bootId: 'boot-1',
      kind: 'display',
      name: 'Display 1',
    },
    controllerId: 'controller-1',
    persistenceError: null,
    resumableSubjects: [],
    monitors: [monitor()],
    screens: [
      {
        config: screenConfig(),
        appliedRevision: 1,
        renderedRevision: 1,
        renderAlive: true,
        monitorAvailable: true,
        error: null,
      },
    ],
    ...overrides,
  };
}

describe('PeerController', () => {
  let directory: string;
  let state: DisplayState;
  let peers: PeerController;

  beforeEach(async () => {
    vi.clearAllMocks();
    directory = await mkdtemp(join(tmpdir(), 'vista-peer-controller-'));
    const store = new AtomicStore(join(directory, 'vista.json'), DocumentSchema);
    state = new DisplayState(await store.read(newDocument), store, vi.fn());
    await state.updateEntry({ snapshot: snapshot(), state: 'live', receivedAt: Date.now(), error: null });
    peers = new PeerController(state, 'controller-1');
  });

  afterEach(async () => {
    vi.useRealTimers();
    await state.flush().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  async function pairPeer() {
    mockRequestVista.mockResolvedValueOnce(nodeState({ controllerId: null })).mockResolvedValueOnce(nodeState());
    await peers.connect(ENDPOINT, SECRET);
    mockRequestVista.mockClear();
  }

  function frames() {
    return mockRequestVista.mock.calls.filter((call) => call[3] === VISTA_DISPLAY_PATH.frame).map((call) => call[4]);
  }

  it.each(['source ID', 'kind', 'controller'])(
    'keeps the confirmed PC after a conflicting %s report',
    async (field) => {
      await pairPeer();
      const different = nodeState({ screens: [] });
      if (field === 'source ID') different.identity.sourceId = 'other-display';
      if (field === 'kind') different.identity.kind = 'lane';
      if (field === 'controller') different.controllerId = 'another-controller';
      mockRequestVista.mockResolvedValue(different);

      await peers.sync(PEER_ID);
      expect(mockRequestVista).toHaveBeenCalledTimes(1);
      expect(peers.list()[0]).toMatchObject({
        error: expect.stringContaining('display PC reported'),
        node: { identity: { sourceId: PEER_ID, kind: 'display' }, controllerId: 'controller-1' },
      });
      expect(frames()).toHaveLength(0);

      const restarted = nodeState();
      restarted.identity.bootId = 'boot-2';
      mockRequestVista.mockResolvedValue(restarted);
      await peers.sync(PEER_ID);
      expect(frames()).toHaveLength(1);
      expect(peers.list()[0]).toMatchObject({ error: null, node: { identity: restarted.identity } });
    },
  );

  it('retains the pairing until the display confirms that it released the controller', async () => {
    await pairPeer();
    mockRequestVista.mockResolvedValueOnce(nodeState());
    await expect(peers.remove(PEER_ID)).rejects.toThrow('display PC reported');
    expect(peers.peer(PEER_ID).desired).toEqual([screenConfig()]);
    mockRequestVista.mockResolvedValueOnce(nodeState({ controllerId: null }));
    await peers.remove(PEER_ID);
    expect(peers.list()).toEqual([]);
  });

  it.each([
    { previous: true, available: false },
    { previous: false, available: true },
    { previous: null, available: false },
  ])(
    'reports the requested monitor after a failed apply (previous $previous, available $available)',
    async ({ previous, available }) => {
      await pairPeer();
      const requested = { ...screenConfig(2), monitorId: 'monitor-two' };
      const report = nodeState({
        monitors: [available ? { ...monitor(), id: requested.monitorId } : monitor()],
        screens:
          previous === null ? [] : nodeState().screens.map((screen) => ({ ...screen, monitorAvailable: previous })),
      });
      mockRequestVista.mockImplementation(async (_endpoint, _secret, _method, path) => {
        if (path === VISTA_DISPLAY_PATH.apply) throw new Error('Could not apply settings');
        return report;
      });

      await expect(peers.apply(PEER_ID, requested)).rejects.toThrow('Could not apply settings');
      expect(peers.list()[0]?.node?.screens[0]).toMatchObject({
        config: requested,
        monitorAvailable: available,
        appliedRevision: previous === null ? null : 1,
        error: 'Could not apply settings',
      });
    },
  );

  it('keeps both selections if the display still reports the screen after removal', async () => {
    await pairPeer();
    mockRequestVista.mockResolvedValueOnce(nodeState());
    await expect(peers.removeScreen(PEER_ID, 'screen-one')).rejects.toThrow('still reports');
    expect(peers.screens().map((s) => s.id)).toEqual(['screen-one', 'screen-one']);
    expect(state.document.peers[0]?.desired.map((s) => s.id)).toEqual(['screen-one']);
  });

  it('replaces the reported selections on removal and keeps them through an outage', async () => {
    await pairPeer();
    const first = nodeState().screens[0]!;
    const second = { ...first, config: { ...first.config, id: 'screen-two', monitorId: 'monitor-two' } };
    const response = nodeState({ screens: [second], persistenceError: 'Check storage' });
    mockRequestVista.mockResolvedValueOnce(response);
    await expect(peers.removeScreen(PEER_ID, 'screen-one')).resolves.toBe('Check storage');
    expect(peers.screens()).toEqual([second.config]);
    expect(peers.list()[0]?.node?.persistenceError).toBe('Check storage');
    mockRequestVista.mockRejectedValueOnce(new Error('Offline'));
    await peers.sync(PEER_ID);
    expect(peers.screens()).toEqual([second.config]);
    expect(peers.list()[0]?.error).toBe('Offline');
  });

  it('keeps requested and reported screens in order and sends each confirmed selection only once', async () => {
    await pairPeer();
    const first = nodeState().screens[0]!;
    const second = { ...first, config: { ...first.config, id: 'screen-two', monitorId: 'monitor-two' } };
    const report = nodeState({ screens: [second, first] });
    mockRequestVista.mockImplementation(async (_endpoint, _secret, _method, path) => {
      if (path === VISTA_DISPLAY_PATH.apply) throw new Error('Could not apply settings');
      return report;
    });
    const requested = {
      ...screenConfig(2),
      selections: [{ ...first.config.selections[0]!, subjectId: 'other' }],
    };

    await expect(peers.apply(PEER_ID, requested)).rejects.toThrow('Could not apply settings');
    expect(peers.screens()).toEqual([requested, second.config, first.config]);
    expect(frames()).toMatchObject([
      {
        configs: [
          { id: 'screen-two', revision: 1 },
          { id: 'screen-one', revision: 1 },
        ],
        entries: [{ snapshot: { sourceId: 'lane-one', subjectId: 'session-one' } }],
      },
    ]);
  });

  it('refreshes an unchanged frame after one second, on clock rollback and on a display restart', async () => {
    await pairPeer();
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    mockRequestVista.mockResolvedValue(nodeState());
    await peers.sync(PEER_ID);
    vi.setSystemTime(start + 1000);
    await peers.sync(PEER_ID);
    expect(frames()).toHaveLength(1);

    vi.setSystemTime(start + 1001);
    await peers.sync(PEER_ID);
    expect(frames()).toHaveLength(2);
    vi.setSystemTime(start + 500);
    await peers.sync(PEER_ID);
    expect(frames()).toHaveLength(3);

    mockRequestVista.mockResolvedValue(nodeState({ identity: { ...nodeState().identity, bootId: 'boot-2' } }));
    await peers.sync(PEER_ID);
    await peers.sync(PEER_ID);
    expect(frames()).toHaveLength(4);
  });

  it('retries a rejected frame immediately and clears the error only after delivery', async () => {
    await pairPeer();
    vi.useFakeTimers({ toFake: ['Date'] });
    mockRequestVista.mockResolvedValueOnce(nodeState()).mockRejectedValueOnce(new Error('Frame rejected'));
    await peers.sync(PEER_ID);
    expect(peers.list()[0]).toMatchObject({ error: 'Frame rejected', node: { identity: { bootId: 'boot-1' } } });

    mockRequestVista.mockResolvedValue(nodeState());
    await peers.sync(PEER_ID);
    expect(peers.list()[0]?.error).toBeNull();
    await peers.sync(PEER_ID);
    expect(frames()).toEqual([expect.objectContaining({ sequence: 0 }), expect.objectContaining({ sequence: 1 })]);
  });

  it('serializes remove behind an in-flight sync so release does not interleave or leave stale caches', async () => {
    await pairPeer();

    let finishRegister!: (value: NodeState) => void;
    const calls: string[] = [];
    mockRequestVista.mockImplementation(async (_endpoint, _secret, _method, path) => {
      calls.push(path);
      if (path === VISTA_DISPLAY_PATH.register) {
        return new Promise<NodeState>((resolve) => {
          finishRegister = resolve;
        });
      }
      if (path === VISTA_DISPLAY_PATH.frame) return nodeState();
      if (path === VISTA_DISPLAY_PATH.release) return nodeState({ controllerId: null });
      throw new Error(`Unexpected path: ${path}`);
    });

    const syncPromise = peers.sync(PEER_ID);
    await vi.waitFor(() => expect(calls).toEqual([VISTA_DISPLAY_PATH.register]));

    const removePromise = peers.remove(PEER_ID);
    const trailingSync = peers.sync(PEER_ID);
    // Allow microtasks to flush so an unqueued remove would have sent /release immediately.
    await Promise.resolve();
    await Promise.resolve();
    expect(calls).toEqual([VISTA_DISPLAY_PATH.register]);

    finishRegister(nodeState());
    await Promise.all([syncPromise, removePromise, trailingSync]);

    expect(calls).toEqual([VISTA_DISPLAY_PATH.register, VISTA_DISPLAY_PATH.frame, VISTA_DISPLAY_PATH.release]);
    expect(state.document.peers).toEqual([]);
    expect(peers.list()).toEqual([]);
  });

  it.each(['restart', 'renewed pairing', 'same session'] as const)(
    'limits cached deliveries and errors to the same display session after reconnecting (%s)',
    async (change) => {
      await pairPeer();
      vi.useFakeTimers({ toFake: ['Date'] });
      const registered = nodeState();
      mockRequestVista.mockImplementation(async (_endpoint, _secret, _method, path) => {
        if (path === VISTA_DISPLAY_PATH.apply) throw new Error('Previous monitor error');
        return registered;
      });
      await expect(peers.apply(PEER_ID, screenConfig(2))).rejects.toThrow('Previous monitor error');
      expect(frames()).toHaveLength(1);
      if (change === 'restart') registered.identity.bootId = 'boot-2';
      const secret = change === 'renewed pairing' ? 'b'.repeat(43) : SECRET;
      await peers.connect(ENDPOINT, secret);
      const screen = peers.list()[0]?.node?.screens[0];
      expect(screen?.config.revision).toBe(change === 'renewed pairing' ? 1 : 2);
      expect(screen?.error).toBe(change === 'same session' ? 'Previous monitor error' : null);
      await peers.sync(PEER_ID);
      expect(frames()).toHaveLength(change === 'same session' ? 1 : 2);
    },
  );

  it('clears cached signatures, frame timestamps, and screen errors on remove so a re-paired PC receives a fresh frame', async () => {
    await pairPeer();

    // The first sync reports a screen error but successfully delivers the previous selection.
    const appliedConfig = screenConfig(2);
    await state.transact((document) => ({
      ...document,
      peers: document.peers.map((peer) => (peer.id === PEER_ID ? { ...peer, desired: [appliedConfig] } : peer)),
    }));
    mockRequestVista.mockImplementation(async (_endpoint, _secret, _method, path) => {
      if (path === VISTA_DISPLAY_PATH.register) return nodeState();
      if (path === VISTA_DISPLAY_PATH.apply) throw new Error('Monitor disconnected');
      if (path === VISTA_DISPLAY_PATH.frame) return nodeState();
      if (path === VISTA_DISPLAY_PATH.release) return nodeState({ controllerId: null });
      throw new Error(`Unexpected path: ${path}`);
    });

    await peers.sync(PEER_ID);
    expect(peers.list()[0]?.node?.screens[0]?.error).toBe('Monitor disconnected');

    await peers.remove(PEER_ID);
    expect(state.document.peers).toEqual([]);

    // Re-pair the same display PC with the same screen and snapshot signature within 1 second.
    mockRequestVista.mockReset();
    await pairPeer();
    expect(peers.list()[0]?.node?.screens[0]?.error).toBeNull();

    const resyncCalls: string[] = [];
    mockRequestVista.mockImplementation(async (_endpoint, _secret, _method, path) => {
      resyncCalls.push(path);
      return nodeState();
    });
    await peers.sync(PEER_ID);
    expect(resyncCalls).toContain(VISTA_DISPLAY_PATH.frame);
  });
});
