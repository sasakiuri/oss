// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { qualificationStandings } from '../src/qualification-standings.mjs';

test('qualification standings apply only the necessary adopted tie criteria to each tied subgroup', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE venue_result_members(workspace,submission,entry,version);
    CREATE TABLE venue_qualification_results(workspace,version,record);`);
  const insert = db.prepare('INSERT INTO venue_qualification_results VALUES(?,?,?)');
  const member = db.prepare('INSERT INTO venue_result_members VALUES(?,?,?,?)');
  const add = (id, totalX10, innerTens, seriesTotalsX10) => {
    member.run('workspace', 's', id, id);
    insert.run(
      'workspace',
      id,
      JSON.stringify({ status: 'RANKED', sourceDigest: 'digest', totalX10, innerTens, seriesTotalsX10 }),
    );
  };
  add('a', 6000, null, null);
  add('b', 5000, 0, [2499, 2501]);
  add('c', 5000, 0, [2499, 2501]);
  add('d', 5000, 0, [2501, 2499]);
  add('e', 5000, 1, null);
  const policy = { tieBreaks: ['INNER_TENS', 'REVERSE_SERIES_X10'], seriesCount: 2, completeTie: 'SHARED_RANK' };
  const run = () =>
    [
      ...qualificationStandings(
        db,
        { workspace: 'workspace', publication: 'pub', candidate: 'candidate', edition: '2' },
        {
          scopeId: 'scope',
          qualification: { policy, digest: 'rule' },
          sources: [{ expectedEntries: '5', submissionId: 's' }],
        },
      ),
    ].join('');
  assert.deepEqual(
    [...run().matchAll(/<tr><td>(\d+)<\/td><td>([a-e])<\/td>/g)].map((m) => m.slice(1)),
    [
      ['1', 'a'],
      ['2', 'e'],
      ['3', 'b'],
      ['3', 'c'],
      ['5', 'd'],
    ],
  );
  policy.completeTie = 'REQUIRE_DECISION';
  assert.throws(run, { code: 'QUALIFICATION_TIE_DECISION_REQUIRED' });
  policy.completeTie = 'SHARED_RANK';
  policy.tieBreaks.reverse();
  assert.throws(run, { code: 'QUALIFICATION_SERIES_REQUIRED' });
  const update = db.prepare('UPDATE venue_qualification_results SET record=json_set(record,?,json(?)) WHERE version=?');
  update.run('$.seriesTotalsX10', '[2499,2501]', 'e');
  update.run('$.innerTens', 'null', 'b');
  assert.throws(run, { code: 'QUALIFICATION_INNER_TENS_REQUIRED' });
  update.run('$.status', '"UNINTERPRETED"', 'b');
  assert.throws(run, { code: 'RESULT_TECHNICAL_INPUT_PENDING' });
});
