// SPDX-License-Identifier: Apache-2.0
import type { NodeState, PeerView, ScreenConfig } from '../shared/model';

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
  const selected = new Set<string>();
  const configs: Pick<ScreenConfig, 'id' | 'revision'>[] = [];
  for (const { config } of node.screens) {
    configs.push({ id: config.id, revision: config.revision });
    for (const selection of config.selections) selected.add(snapshotKey(selection));
  }
  const entries = state.getEntries(selected);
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
