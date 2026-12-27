// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The grant file of an installation: the operators' stored grants. Enrollment changes it, and result certification
// reads it, under one lock.
import { realpathSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { utcInstantKey } from '../records/cases/utc-instant.mjs';
import { validateRecord } from '../wire.mjs';

import { readAccessJson } from './access-json.mjs';
import { roleOf, roles } from './roles.mjs';

export const permissions = new Set(Object.keys(roles));

/**
 * The assignment a grant binds. Enrollment and request authentication must bind the same person and assignment.
 * @returns {Record<string, any>}
 */
export function grantTerms(grant) {
  return roleOf(grant.permission)?.terms(grant) ?? {};
}

export const fingerprint = /^(?:[A-F\d]{2}:){31}[A-F\d]{2}$/;
export const tokenHash = /^[a-f\d]{64}$/;

export function requiredText(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Missing ' + field);
  return value;
}

export function readGrants(path) {
  const grants = readAccessJson(path);
  if (!Array.isArray(grants)) throw new Error('Invalid grant file');
  const ids = new Set();
  const hashes = new Set();
  for (const item of grants) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.certificateFingerprint256 !== 'string' ||
      !permissions.has(item.permission) ||
      !fingerprint.test(item.certificateFingerprint256) ||
      !Number.isFinite(Date.parse(item.validFrom)) ||
      !Number.isFinite(Date.parse(item.validUntil))
    ) {
      throw new Error('Invalid stored grant');
    }
    grantTerms(item);
    for (const key of ['workspaceId', 'meetId', 'principalId']) validateRecord('Id', item[key]);
    for (const key of ['validFrom', 'validUntil']) validateRecord('Timestamp', item[key]);
    if (utcInstantKey(item.validFrom) >= utcInstantKey(item.validUntil)) throw new Error('Invalid stored grant');
    if ('grantId' in item) {
      validateRecord('Id', item.grantId);
      if (ids.has(item.grantId)) throw new Error('Duplicate grant ID');
      ids.add(item.grantId);
    }
    const revoked = 'revokedAt' in item;
    const hash = revoked ? item.revokedTokenSha256 : item.tokenSha256;
    if (
      typeof hash !== 'string' ||
      !tokenHash.test(hash) ||
      hashes.has(hash) ||
      (revoked ? 'tokenSha256' in item || !Number.isFinite(Date.parse(item.revokedAt)) : 'revokedTokenSha256' in item)
    ) {
      throw new Error('Invalid or ambiguous stored bearer hash');
    }
    if (revoked) {
      validateRecord('Timestamp', item.revokedAt);
      validateRecord('Id', item.revokedBy);
      requiredText(item.revocationAuthorizationRef, 'recorded revocation authorization');
    }
    hashes.add(hash);
  }
  return grants;
}

// Enrollment changes and result certification share this lock through the ledger COMMIT.
export function withEnrollmentGrants(path, operation) {
  const ledger = realpathSync(path);
  const lock = new DatabaseSync(ledger + '.enrollment-lock.sqlite');
  try {
    lock.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
    return operation(readGrants(ledger));
  } finally {
    lock.close();
  }
}
