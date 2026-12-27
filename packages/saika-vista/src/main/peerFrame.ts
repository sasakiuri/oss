// SPDX-License-Identifier: Apache-2.0
import type { NodeState, PeerView } from '../shared/model';

import type { DisplayState } from './DisplayState';
import { snapshotKey } from './document';

/** The last report, screen errors and successful frame belong to one paired display PC. */
export interface PeerDelivery {
  readonly view: PeerView;
  readonly screenErrors?: ReadonlyMap<string, string>;
  readonly sent?: { readonly signature: string; readonly at: number };
}

/** Use the screens the display actually saved, even when a requested change failed. */
export function nextPeerFrame(state: Pick<DisplayState, 'getEntries'>, node: NodeState, previous?: PeerDelivery) {
  const selected = new Set(node.screens.flatMap(({ config }) => config.selections.map(snapshotKey)));
  const entries = state.getEntries(selected);
  const configs = node.screens.map(({ config }) => ({ id: config.id, revision: config.revision }));
  const signature = JSON.stringify({
    entries: entries.map((entry) => [
      entry.snapshot.sourceId,
      entry.snapshot.subjectId,
      entry.snapshot.revision,
      entry.state,
    ]),
    configs,
  });
  // Heartbeats refresh source freshness. The display acknowledges rendering separately.
  const elapsed = Date.now() - (previous?.sent?.at ?? 0);
  if (
    previous?.sent?.signature !== signature ||
    elapsed < 0 ||
    elapsed > 1000 ||
    node.identity.bootId !== previous.view.node?.identity.bootId
  ) {
    return { signature, configs, entries };
  }
  return null;
}
