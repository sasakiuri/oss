// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';

import { RequestHistory } from '../src/vista-node/requestHistory';

it('retains IDs through the expiry millisecond without extending their lifetime on rejection', () => {
  const history = new RequestHistory(2, 60_000);
  expect(history.consume('a', 10)).toBe(true);
  expect(history.consume('a', 11)).toBe(false);
  expect(history.consume('b', 11)).toBe(true);
  expect(history.consume('a', 60_010)).toBe(false);
  expect(history.consume('c', 60_010)).toBe(false);
  expect(history.consume('a', 60_011)).toBe(true);
  expect(history.consume('b', 60_011)).toBe(false);
  expect(history.consume('c', 60_012)).toBe(true);
});

it('expires later insertions behind a live ID after repeated clock corrections', () => {
  const history = new RequestHistory(3, 10);
  expect(history.consume('first', 15)).toBe(true);
  expect(history.consume('second', 4)).toBe(true);
  expect(history.consume('third', 2)).toBe(true);
  expect(history.consume('fourth', 12)).toBe(false);
  expect(history.consume('fourth', 13)).toBe(true);
  expect(history.consume('fifth', 14)).toBe(false);
  expect(history.consume('fifth', 15)).toBe(true);
  expect(history.consume('first', 25)).toBe(false);
  expect(history.consume('first', 26)).toBe(true);
});
