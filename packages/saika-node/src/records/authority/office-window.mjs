// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { addUtcMilliseconds, elapsedAtLeast } from '../cases/utc-instant.mjs';

// The desk and the archived review must allow the same reserve after the planned end.
const reserveMs = 24 * 60 * 60 * 1000;

export function requiredOfficeEnd(plannedEnd) {
  return addUtcMilliseconds(plannedEnd, reserveMs);
}

export function coversOfficeReserve(plannedEnd, requiredUntil) {
  return elapsedAtLeast(plannedEnd, requiredUntil, BigInt(reserveMs));
}
