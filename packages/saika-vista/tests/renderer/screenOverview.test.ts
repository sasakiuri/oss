// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { screenOverview } from '../../src/renderer/operator/screenOverview';
import type { NodeState } from '../../src/shared/model';
import { monitor, screenConfig } from '../fixtures';

function display(sourceId: string): NodeState {
  return {
    identity: { protocolVersion: 1, sourceId, bootId: 'boot', kind: 'display', name: 'Hall PC' },
    controllerId: null,
    persistenceError: null,
    resumableSubjects: [],
    monitors: [monitor()],
    screens: [
      {
        config: screenConfig(),
        appliedRevision: 1,
        renderedRevision: null,
        renderAlive: false,
        monitorAvailable: true,
        error: null,
      },
    ],
  };
}

describe('operator screen overview', () => {
  it('uses both PC and screen IDs and keeps the local display first', () => {
    const local = display('local');
    const peer = display('remote');
    const peers = [
      { id: 'offline', endpoint: 'first', node: null, error: 'offline' },
      { id: 'remote', endpoint: 'second', node: peer, error: null },
    ];
    const selected = peer.screens[0]!;
    const overview = screenOverview(
      { local, peers, controllerRelease: null },
      { nodeId: 'remote', id: selected.config.id, initial: screenConfig(3) },
    );
    expect(overview.nodes).toEqual([local, peer]);
    expect(overview.screens.map(({ node }) => node.identity.sourceId)).toEqual(['local', 'remote']);
    expect(overview.selectedNode).toBe(peer);
    expect(overview.selectedScreen).toBe(selected);
    expect(overview.initial).toBe(selected.config);
    expect(overview.localControlled).toBe(false);
  });

  it('retains the initial draft when only another PC has a matching ID', () => {
    const local = display('local');
    const initial = screenConfig(3);
    const pending = screenOverview(
      { local, peers: [], controllerRelease: 'pending' },
      { nodeId: 'remote', id: initial.id, initial },
    );
    expect(pending.selectedScreen).toBeUndefined();
    expect(pending.initial).toBe(initial);
    expect(pending.localControlled).toBe(true);
    local.controllerId = 'controller';
    const closed = screenOverview({ local, peers: [], controllerRelease: null }, null);
    expect(closed.initial).toBeUndefined();
    expect(closed.localControlled).toBe(true);
  });
});
