// SPDX-License-Identifier: Apache-2.0
import type { AppState, NodeState, ScreenConfig } from '../../shared/model';

import { operatorMonitors } from './catalogLabels';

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

/** Monitor occupancy includes screens hidden by the search filter. */
export function screenGroup(node: NodeState, name: string, filter: string) {
  const monitors = operatorMonitors(node.monitors);
  const labels = new Map<string, string>();
  for (const monitor of monitors) {
    if (!labels.has(monitor.id)) labels.set(monitor.id, monitor.label);
  }

  const query = filter.toLowerCase();
  const occupied = new Set<string>();
  const visible = [];
  for (const screen of node.screens) {
    const { monitorId } = screen.config;
    occupied.add(monitorId);
    if (!query || `${screen.config.name} ${name}`.toLowerCase().includes(query)) {
      visible.push({ screen, monitorLabel: labels.get(monitorId) });
    }
  }
  return { node, name, monitors, occupied, visible };
}
