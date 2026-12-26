// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from 'node:util';

import { VISTA_PROTOCOL_VERSION } from '@sasakiuri/saika-protocol/Vista';

import type { PeerView, ScreenConfig } from '../shared/model';

import type { Document } from './document';

/** Restoring one PC from a backup can leave the same revision on two different configurations. */
export function screenConflict(requested: ScreenConfig, actual?: ScreenConfig): string | null {
  return actual?.revision === requested.revision && !isDeepStrictEqual(actual, requested)
    ? 'Conflicting screen settings use the same revision on the display PC. Apply the settings again.'
    : null;
}

/** Combines requested screen settings with the last status received from the display PC. */
export function peerView(
  peer: Document['peers'][number],
  cached: PeerView | undefined,
  screenErrors: ReadonlyMap<string, string> | undefined,
): PeerView {
  const reported = cached?.node;
  const error = cached?.error ?? (reported ? null : 'Waiting for the display PC to reconnect');
  const screens = peer.desired.map((config) => {
    const actual = reported?.screens.find((screen) => screen.config.id === config.id);
    const conflict = screenConflict(config, actual?.config);
    return {
      config,
      appliedRevision: conflict ? null : (actual?.appliedRevision ?? null),
      renderedRevision: actual?.renderedRevision ?? null,
      renderAlive: !error && !conflict && (actual?.renderAlive ?? false),
      monitorAvailable: actual?.monitorAvailable ?? !!reported,
      error: error ?? conflict ?? screenErrors?.get(config.id) ?? actual?.error ?? null,
    };
  });
  return {
    id: peer.id,
    endpoint: reported ? cached.endpoint : peer.endpoint,
    error,
    node: reported
      ? { ...reported, screens }
      : {
          identity: {
            protocolVersion: VISTA_PROTOCOL_VERSION,
            sourceId: peer.id,
            bootId: 'unconfirmed',
            kind: 'display',
            name: peer.endpoint,
          },
          controllerId: null,
          persistenceError: null,
          resumableSubjects: [],
          monitors: [],
          screens,
        },
  };
}
