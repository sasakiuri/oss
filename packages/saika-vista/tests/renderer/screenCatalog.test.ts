// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { screenCatalog } from '../../src/renderer/operator/screenCatalog';
import type { SourceView } from '../../src/shared/model';
import { screenConfig } from '../fixtures';

function source(id: string): SourceView {
  return {
    id,
    endpoint: id + '.test',
    state: 'connected',
    error: null,
    catalog: {
      identity: { protocolVersion: 1, sourceId: id, bootId: 'boot', kind: 'lane', name: 'Lane' },
      subjects: ['morning', 'evening'].map((subject) => ({
        id: subject,
        label: 'Relay',
        eventCode: 'AR60',
        competition: null,
        relay: null,
        availability: 'available',
        reason: null,
      })),
    },
  };
}

describe('screen editor catalog', () => {
  it('uses one catalog per selected source and keeps the saved and draft sessions separate', () => {
    const sources = [source('saved'), source('draft'), source('other')];
    const selection = screenConfig().selections[0]!;
    const draft = { ...selection, sourceId: 'draft', subjectId: 'morning' };
    const requested = { ...selection, sourceId: 'saved', subjectId: 'morning' };
    const catalog = screenCatalog(sources, [draft, { ...draft, subjectId: 'evening' }, selection], [requested]);
    expect(catalog.sources.map((s) => s.prefix)).toEqual(['[saved.test] ', '[draft.test] ', '[other.test] ']);
    expect([...catalog.subjects.keys()]).toEqual(['draft', 'saved']);
    const options = catalog.subjects.get('draft')!.options;
    expect(options.map((s) => s.prefix)).toEqual(['[morning] ', '[evening] ']);
    expect(catalog.subjects.get('draft')!.byId.get('morning')).toBe(options[0]);
    expect(catalog.subjects.get('saved')!.byId.get('morning')).not.toBe(options[0]);
    expect(sources[1]!.catalog.subjects[0]).not.toHaveProperty('prefix');
  });

  it('uses the first source for a repeated source ID', () => {
    const first = source('lane-one');
    const second = { ...source('lane-one'), endpoint: 'later.test' };
    second.catalog.subjects[0]!.label = 'Different label';
    const catalog = screenCatalog([first, second], screenConfig().selections);
    expect(catalog.sourceById.get('lane-one')).toBe(catalog.sources[0]);
    expect(catalog.subjects.get('lane-one')!.byId.get('morning')?.label).toBe('Relay');
  });
});
