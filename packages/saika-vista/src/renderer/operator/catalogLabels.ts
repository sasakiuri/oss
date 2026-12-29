// SPDX-License-Identifier: Apache-2.0
import type { AppState, Monitor, SourceView } from '../../shared/model';

/** Prefer a short, stable reference for matching names. Use complete IDs
 * when even the references match, e.g. a new device at a saved address. */
function distinguish<T extends { id: string }>(
  items: T[],
  label: (item: T) => string,
  reference: (item: T) => string,
  referenceVisible = false,
) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const name = label(item).trim().replace(/\s+/gu, ' ');
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name, [item]);
  }
  const prefixes = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length === 1) continue;
    const references = group.map(reference);
    const unique = new Set(references).size === group.length;
    if (unique && referenceVisible) continue;
    group.forEach(({ id }, index) => prefixes.set(id, `[${unique ? references[index] : id}] `));
  }
  return items.map((item) => ({ ...item, prefix: prefixes.get(item.id) ?? '' }));
}

/** Keep the original node and screen IDs for control, even when two hosts share a name. */
export function displayLabels({ local, peers }: AppState, { endpointVisible = false } = {}) {
  const displays = [
    { id: local.identity.sourceId, name: local.identity.name, endpoint: 'This PC' },
    ...peers.map(({ id, node, endpoint }) => ({ id, name: node?.identity.name || 'Display PC', endpoint })),
  ];
  const labeled = distinguish(
    displays,
    (display) => display.name,
    (display) => display.endpoint,
    endpointVisible,
  );
  return new Map(labeled.map(({ id, name, prefix }) => [id, prefix + name]));
}

/** Identical monitor models can expose the same name and dimensions on one PC. */
export function operatorMonitors(monitors: Monitor[]) {
  return distinguish(
    monitors,
    (monitor) => monitor.name,
    (monitor) => monitor.id,
  ).map((monitor) => ({ ...monitor, label: monitor.prefix + monitor.name }));
}

/** Run numbers restart for each competition. Never change saved or audience labels. */
export function operatorSubjects(subjects: SourceView['catalog']['subjects']) {
  return distinguish(
    subjects,
    ({ label }) => label,
    ({ id }) => (id.length > 16 ? `…${Array.from(id).slice(-8).join('')}` : id),
  );
}

/** All Director PCs advertise the same name. The registration card already shows the endpoint. */
export function operatorSources(sources: SourceView[], { endpointVisible = false } = {}) {
  return distinguish(
    sources,
    (source) => source.catalog.identity.name || source.endpoint,
    (source) => source.endpoint,
    endpointVisible,
  );
}
