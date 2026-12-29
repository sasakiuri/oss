// SPDX-License-Identifier: Apache-2.0
import type { Selection, SourceView } from '../../shared/model';

import { operatorSources, operatorSubjects } from './catalogLabels';

/** Match the first occurrence, as the source and session selectors do. */
function byId<T extends { id: string }>(items: T[]): ReadonlyMap<string, T> {
  const index = new Map<string, T>();
  for (const item of items) if (!index.has(item.id)) index.set(item.id, item);
  return index;
}

function subjectChoices(source: SourceView) {
  const options = operatorSubjects(source.catalog.subjects);
  return { options, byId: byId(options) };
}

/** Share operator-only labels across the editable selections and the monitor's saved request. */
export function screenCatalog(
  sources: SourceView[],
  draft: readonly Selection[],
  requested: readonly Selection[] = [],
) {
  const options = operatorSources(sources);
  const sourceById = byId(options);
  const subjects = new Map<string, ReturnType<typeof subjectChoices>>();
  for (const { sourceId } of [...draft, ...requested]) {
    if (subjects.has(sourceId)) continue;
    const source = sourceById.get(sourceId);
    if (source) subjects.set(sourceId, subjectChoices(source));
  }
  return { sources: options, sourceById, subjects };
}

export type ScreenCatalog = ReturnType<typeof screenCatalog>;
