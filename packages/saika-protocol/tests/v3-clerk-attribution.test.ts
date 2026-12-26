// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';

import { readClerkAttribution } from '../src/v3/clerk-attribution';

it('projects only the legacy account-only field and preserves its raw value', () => {
  const legacy = Object.freeze({ recordedByPersonId: 'historical account' });
  expect(readClerkAttribution(legacy, 'recordedBy')).toEqual({
    recordedByPrincipalId: 'historical account',
    recordedByPersonId: null,
  });
  expect(legacy).toEqual({ recordedByPersonId: 'historical account' });
});

it('never substitutes a person for an explicit account, including malformed account fields', () => {
  for (const account of ['separate account', null]) {
    const current = { enteredByPrincipalId: account, enteredByPersonId: 'linked person' };
    expect(readClerkAttribution(current, 'enteredBy')).toBe(current);
  }
});
