// SPDX-License-Identifier: Apache-2.0
import type { AppState, ScreenConfig } from '../../shared/model';

export type ScreenSelection = { nodeId: string; id: string; initial?: ScreenConfig };

/** A screen ID is local to its display PC. Keep the unsaved draft until a status arrives on that PC. */
export function screenOverview(
  state: Pick<AppState, 'local' | 'peers' | 'controllerRelease'>,
  selection: ScreenSelection | null,
) {
  const nodes = [state.local, ...state.peers.flatMap((p) => (p.node ? [p.node] : []))];
  const screens = nodes.flatMap((node) => node.screens.map((screen) => ({ node, screen })));
  const selectedNode = nodes.find((node) => node.identity.sourceId === selection?.nodeId);
  const selectedScreen = selectedNode?.screens.find((screen) => screen.config.id === selection?.id);
  const initial = selectedScreen?.config ?? selection?.initial;
  const localControlled = Boolean(state.local.controllerId || state.controllerRelease);
  return { nodes, screens, selection, selectedNode, selectedScreen, initial, localControlled };
}
