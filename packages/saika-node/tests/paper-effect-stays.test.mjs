// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { applyPaperStay, stayedEffects } from '../src/records/procedures/paper-effect-stays.mjs';

test('lifting a named order keeps overlapping effects held under their own orders', () => {
  const first = randomUUID(),
    second = randomUUID(),
    appeal = randomUUID();
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  const stay = (effectIds) => ({ status: 'STAY', effectIds, appealCaseId: appeal, expiresAt: null });
  const lift = (id, effects) => ({ ...stay(effects), status: 'LIFT', stayOrderId: id });
  const one = applyPaperStay([], first, stay([a, b]));
  const two = applyPaperStay(one, second, stay([b, c]));
  const partial = applyPaperStay(two, randomUUID(), lift(first, [a]));
  assert.deepEqual(stayedEffects(partial), [b, c].sort());
  assert.deepEqual(stayedEffects(applyPaperStay(partial, randomUUID(), lift(first, [b]))), [b, c].sort());
  assert.deepEqual(stayedEffects(two), [a, b, c].sort());
  assert.throws(() => applyPaperStay(partial, randomUUID(), lift(first, [a])), { code: 'STAY_ORDER_MISMATCH' });
  assert.throws(() => applyPaperStay(partial, randomUUID(), { ...lift(first, [b]), appealCaseId: randomUUID() }), {
    code: 'STAY_ORDER_MISMATCH',
  });
  assert.throws(() => applyPaperStay(partial, randomUUID(), lift(randomUUID(), [b])), { code: 'STAY_ORDER_MISMATCH' });
  assert.throws(() => applyPaperStay([], randomUUID(), stay([a, a])), { code: 'STAY_EFFECTS_INVALID' });
});
