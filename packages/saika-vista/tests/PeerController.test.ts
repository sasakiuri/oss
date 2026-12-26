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
    await state.flush().catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  });

  async function pairPeer() {
    mockRequestVista.mockResolvedValueOnce(nodeState({ controllerId: null })).mockResolvedValueOnce(nodeState());
    await peers.connect(ENDPOINT, SECRET);
    mockRequestVista.mockClear();
  }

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

  it('clears cached signatures, frame timestamps, and screen errors on remove so a re-paired PC receives a fresh frame', async () => {
    await pairPeer();

    // First sync fails apply for screen-one (recording screenErrors) and sends a frame (recording signatures/frameAt).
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
