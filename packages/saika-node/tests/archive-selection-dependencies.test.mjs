// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { affectedSelectionPapers } from '../src/records/archive/archive-selection-dependencies.mjs';

const paper = (selectionId, sources = {}) => ({
  selectionId,
  entryIds: [],
  teamIds: [],
  parentSelectionIds: [],
  ...sources,
});
test('follows overlapping selection papers once and preserves the filed commencement status', () => {
  const papers = [
    paper('combined', { parentSelectionIds: ['individual', 'relay'] }),
    paper('relay', { parentSelectionIds: ['team'], commencement: { status: 'REPORTED_STARTED' } }),
    paper('team', { teamIds: ['west'] }),
    paper('unrelated', { entryIds: ['b'] }),
    paper('individual', { entryIds: ['a'] }),
  ];
  const result = affectedSelectionPapers(papers, new Set(['a']), new Set(['west']));
  assert.deepEqual(result.map((r) => r.selectionId).sort(), ['combined', 'individual', 'relay', 'team']);
  assert.deepEqual(result.find((r) => r.selectionId === 'relay').commencement, { status: 'REPORTED_STARTED' });
  assert.deepEqual(result.find((r) => r.selectionId === 'combined').affectedParents.sort(), ['individual', 'relay']);
});
test('unresolved or circular sources prevent the archive from reporting complete dependencies', () => {
  assert.throws(
    () => affectedSelectionPapers([paper('a', { parentSelectionIds: ['b'] })], new Set(), new Set()),
    /missing parent/i,
  );
  assert.throws(
    () =>
      affectedSelectionPapers(
        [paper('a', { parentSelectionIds: ['b'] }), paper('b', { parentSelectionIds: ['a'] })],
        new Set(),
        new Set(),
      ),
    /cycle/i,
  );
  assert.throws(() => affectedSelectionPapers([paper('a'), paper('a')], new Set(), new Set()), /Duplicate selection/);
});
