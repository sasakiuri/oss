// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { authorityPayloadDigest } from '../procedure-validation.mjs';
import { utcTermState } from '../records/cases/utc-instant.mjs';
import { ApiError, validateRecord } from '../wire.mjs';

import { grantTerms, readGrants } from './grant-file.mjs';
import { roleOf } from './roles.mjs';

export { grantTerms, permissions } from './grant-file.mjs';

export function resultGrantDigest(grant) {
  const { grantId, workspaceId, meetId, principalId, permission, certificateFingerprint256, validFrom, validUntil } =
    grant;
  return authorityPayloadDigest({
    grantId,
    workspaceId,
    meetId,
    principalId,
    permission,
    certificateFingerprint256,
    validFrom,
    validUntil,
    ...grantTerms(grant),
  });
}

/**
 * @typedef {PrincipalFields & Record<string, any>} Principal An identified request and its grant terms.
 * @typedef {object} PrincipalFields
 * @property {string} principalId
 * @property {string} workspaceId
 * @property {string} meetId
 * @property {string} permission
 * @property {any[]} authorityApprovals The local approvals of a permission that reads them, else none.
 * @property {string} [grantId] A result official's grant.
 * @property {string} [grantDigest] A result official's grant digest.
 * @property {string} personId A grant term of the permissions that bind a person (roles.mjs).
 * @property {string[]} caseIds A grant term of the permissions assigned to cases (roles.mjs).
 */

// The operator binds the local account, client certificate and workspace during enrollment.
// Re-read grants on each request so revocation also applies to existing TLS connections.
export function identify(req, config) {
  const match = /^Bearer ([A-Za-z0-9._~-]{32,512})$/i.exec(req.headers.authorization ?? '');
  const peer = match && req.socket.authorized && req.socket.getPeerX509Certificate()?.fingerprint256;
  if (!peer) throw new ApiError(401, 'AUTHENTICATION_REQUIRED');
  const token = createHash('sha256').update(match[1]).digest();
  let grants;
  try {
    // Apply the enrollment checks to the entire registry before selecting a credential by value.
    grants = readGrants(config.grants);
  } catch (error) {
    if (error.syscall) throw error;
    throw new ApiError(403, 'ACCESS_DENIED');
  }
  const now = Date.now();
  const grant = grants.find(
    (item) =>
      !('revokedAt' in item) &&
      item.workspaceId === config.workspaceId &&
      item.meetId === config.meetId &&
      item.certificateFingerprint256 === peer &&
      timingSafeEqual(token, Buffer.from(item.tokenSha256, 'hex')) &&
      utcTermState(item, now) === 'ACTIVE',
  );
  if (!grant) throw new ApiError(403, 'ACCESS_DENIED');
  const terms = grantTerms(grant);
  if (req.headers['if-saika-profile'] !== undefined && req.headers['if-saika-profile'] !== config.profileId)
    throw new ApiError(412, 'PROFILE_CHANGED');
  if (req.headers['if-saika-principal'] !== undefined && req.headers['if-saika-principal'] !== grant.principalId)
    throw new ApiError(412, 'PRINCIPAL_CHANGED');
  const role = roleOf(grant.permission);
  if (
    req.headers['if-saika-person'] !== undefined &&
    (!role.personBound || req.headers['if-saika-person'] !== terms.personId)
  )
    throw new ApiError(412, 'PERSON_CHANGED');
  let approvals;
  return /** @type {Principal} */ ({
    ...terms,
    ...(role.resultGrant
      ? { grantId: validateRecord('Id', grant.grantId), grantDigest: resultGrantDigest(grant) }
      : {}),
    get authorityApprovals() {
      return (approvals ??=
        role.localApprovals && config.authorityApprovals
          ? JSON.parse(readFileSync(config.authorityApprovals, 'utf8'))
          : []);
    },
    principalId: grant.principalId,
    workspaceId: grant.workspaceId,
    meetId: grant.meetId,
    permission: grant.permission,
  });
}
