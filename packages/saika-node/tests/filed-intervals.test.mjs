// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The same filed interval papers read by the archived interval check (exact integers) and by the exhibition
// clock (milliseconds as numbers): both count overlapping credit once, leave out documented freezes and accept a
// separate allowance only on grounds of its own.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { migrateLedger } from '../src/ledger/schema.mjs';
import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { inspectIntervalAccounting } from '../src/records/archive/archive-interval-accounting.mjs';
import { openExhibitionClocks } from '../src/records/procedures/exhibition-clocks.mjs';

test('the archived interval check and the exhibition clock credit the same filed papers alike', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateLedger(db);
  const intervalOriginal = digest('interval original');
  const config = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    exhibitionClockSheet: {
      format: 'saika.exhibition-score-clock.v1',
      openedAt: new Date(Math.floor(Date.now() / 1000) * 1000 - 3_600_000).toISOString(),
      eventId: randomUUID(),
      cellId: randomUUID(),
      intervalOriginal,
      durationMs: 3_600_000,
      participants: [{ personId: randomUUID(), frozen: [] }],
    },
  };
  const clocks = /** @type {any} */ (openExhibitionClocks(db, config, false));
  const { attempt } = /** @type {any} */ (db.prepare('SELECT attempt FROM exhibition_attempt_clocks').get());
  const [stoppage, report, appeal] = ['stoppage report', 'freeze report', 'appeal ruling'].map((text) => digest(text));
  const paper = (kind, fromMs, untilMs, basisDigest) => ({
    kind,
    attemptId: attempt,
    intervalId: randomUUID(),
    intervalDigest: intervalOriginal,
    basisDigest,
    fromMs: String(fromMs),
    untilMs: String(untilMs),
    documentDigest: digest(kind + fromMs + basisDigest),
  });
  const papers = [
    paper('ELAPSED_CREDIT', 0, 60_000, stoppage),
    paper('ELAPSED_CREDIT', 30_000, 90_000, stoppage),
    paper('DOCUMENTED_FREEZE', 40_000, 50_000, report),
    // Grounds of their own: counted once, separately from compensation.
    paper('SEPARATE_ALLOWANCE', 100_000, 130_000, appeal),
    paper('SEPARATE_ALLOWANCE', 120_000, 125_000, appeal),
    // Not independent: the grounds of the elapsed credit, and the interval original itself.
    paper('SEPARATE_ALLOWANCE', 200_000, 210_000, stoppage),
    paper('SEPARATE_ALLOWANCE', 300_000, 305_000, intervalOriginal),
  ];

  const archived = inspectIntervalAccounting(papers);
  assert.deepEqual(archived.balance, {
    documentedFreezeMs: '10000',
    filedElapsedCreditMs: '120000',
    uniqueElapsedOutsideFreezeMs: '80000',
    duplicateElapsedCreditMs: '40000',
  });
  assert.deepEqual(archived.unsupportedAllowances, [papers[5].documentDigest, papers[6].documentDigest]);

  const relief = (compensationMs, additionalAllowanceMs) =>
    clocks.accounting(
      {
        target: { targetId: attempt },
        payload: { compensationMs, additionalAllowanceMs: String(additionalAllowanceMs) },
      },
      papers,
    );
  const refused = { status: 409, code: 'DUPLICATE_OR_UNSUPPORTED_CLOCK_CREDIT' };
  // The clock credits exactly the unique elapsed time outside the freeze that the archived check reports.
  assert.deepEqual(relief(archived.balance.uniqueElapsedOutsideFreezeMs, 0).compensation, [
    [0, 40_000],
    [50_000, 90_000],
  ]);
  assert.throws(() => relief('80001', 0), refused);
  // And the separate allowance covered by independent grounds only: 30 s, counted once.
  assert.deepEqual(relief('0', 30_000).allowances, [{ basis: appeal, spans: [[100_000, 130_000]] }]);
  assert.throws(() => relief('0', 30_001), refused);
});
