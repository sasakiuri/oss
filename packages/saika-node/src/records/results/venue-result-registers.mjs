// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';

import { authorityPayloadDigest as digest, receiptScopeKey } from '../../procedure-validation.mjs';
import { requireValue, validateRecord } from '../../wire.mjs';

import { registeredExport } from './official-result-xml.mjs';
import { readAttemptTimetable } from './venue-attempt-timetable.mjs';

/** @typedef {import('@sasakiuri/saika-protocol/v3').VenueResultRegister} VenueResultRegister */
/** @typedef {ReturnType<typeof prepareRegister>} VenueResultPlan */
/** @typedef {ReturnType<typeof prepareVenue>} RegisteredVenue */

/** @param {import('@sasakiuri/saika-protocol/v3').Dependency[]} dependencies */
export function ruleBasis(dependencies) {
  const basis = dependencies.filter((dep) => dep.kind === 'RULE' || dep.kind === 'ENGINE');
  requireValue(
    basis.some((dep) => dep.kind === 'RULE'),
    'VENUE_RULE_MANIFEST_REQUIRED',
  );
  const byKey = new Map(basis.map((dep) => [JSON.stringify([dep.kind, dep.id]), dep]));
  requireValue(byKey.size === basis.length, 'DUPLICATE_RULE_BASIS');
  return [...byKey.keys()].sort().map((key) => byKey.get(key));
}

/**
 * The original local roster commits to the JSON array of sorted IDs. External profiles and
 * timetable filings extend that identity without changing the digest of older registers.
 * @param {VenueResultRegister['venues'][number]} venue
 * @param {VenueResultRegister['attemptTimetable']} filing
 */
function prepareVenue(venue, filing) {
  const { venueId, sourceEpoch, resultOwner, entryIds, externalResultSource } = venue;
  const ordered = [...entryIds].sort();
  const entries = new Set(ordered);
  const external = externalResultSource && registeredExport(externalResultSource, entries);
  const rosterDigest = external
    ? digest([ordered, external])
    : 'sha256:' + createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
  const entryDigest = filing ? digest([rosterDigest, filing]) : rosterDigest;
  return { venueId, sourceEpoch, resultOwner, entryDigest, ordered, entries, external };
}

/** @param {VenueResultRegister} register */
function prepareRegister(db, blobs, config, register) {
  const { scopeId, scope, ruleDependencies, venues, attemptTimetable: filing } = register;
  const timetable = filing && readAttemptTimetable(db, blobs, config, register);
  const basis = ruleBasis(ruleDependencies);
  requireValue(basis.length === ruleDependencies.length, 'INVALID_RULE_BASIS');
  /** @type {Map<string, RegisteredVenue>} */
  const byVenue = new Map();
  const assigned = new Set();
  const scopeDigest = receiptScopeKey(scope);
  for (const venue of venues) {
    requireValue(!byVenue.has(venue.venueId), 'DUPLICATE_RESULT_VENUE');
    for (const entryId of venue.entryIds) {
      requireValue(!assigned.has(entryId), 'CONFLICTING_VENUE_ENTRY_ASSIGNMENT');
      assigned.add(entryId);
    }
    byVenue.set(venue.venueId, prepareVenue(venue, filing));
  }
  const orderedVenues = [...byVenue.keys()].sort();
  const registerDigest = digest({
    scopeId,
    scopeDigest,
    basis,
    venues: orderedVenues.map((id) => {
      const { venueId, sourceEpoch, resultOwner, entryDigest } = byVenue.get(id);
      return { venueId, sourceEpoch, entryDigest, ...(resultOwner && { resultOwner }) };
    }),
  });
  return { scopeId, scope, scopeDigest, basis, byVenue, orderedVenues, registerDigest, timetable, filing };
}

/** Validate every scope before the caller binds any assignments to the ledger. */
export function readVenueResultRegisters(db, blobs, config) {
  /** @type {Map<string, VenueResultPlan>} */
  const plans = new Map();
  for (const value of config.venueResultRegisters ?? []) {
    const register = validateRecord('VenueResultRegister', value);
    const { scopeId, scope } = register;
    requireValue(scope.meetId === config.meetId && !plans.has(scopeId), 'INVALID_VENUE_RESULT_REGISTER');
    plans.set(scopeId, prepareRegister(db, blobs, config, register));
  }
  return plans;
}
