// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { ApiError } from '../../wire.mjs';
import { casePartySources } from '../cases/case-entries.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

export function checkPartyHearing(db, workspace, current, proposal, policy, cut, through) {
  const rule = policy.partyHearingRule;
  if (!proposal.ruleRefs.some((ref) => isDeepStrictEqual(ref, rule.ruleRef)))
    throw new ApiError(409, 'PARTY_HEARING_RULE_REQUIRED');
  const sources = casePartySources(db, workspace, current, cut.caseRevision);
  const parties = new Set();
  for (const source of rule.parties) {
    if (!sources[source].length || sources[source].some((id) => !id))
      throw new ApiError(409, 'HEARING_PARTY_UNIDENTIFIED');
    for (const id of sources[source]) parties.add(id);
  }
  const responses = db.prepare(
    `SELECT record_bytes FROM case_entries WHERE workspace=? AND case_id=? AND operation='RecordPartySubmission'
    AND entry_id IN (SELECT value FROM json_each(?)) AND json_extract(CAST(record_bytes AS TEXT),'$.submissionKind')='RESPONSE'
    ORDER BY revision DESC`,
  );
  // A correction under the same clause supersedes that party's earlier account for this review.
  for (const { record_bytes } of responses.iterate(workspace, current.caseId, JSON.stringify(cut.partySubmissionIds))) {
    const { partyId, hearing, evidenceRefs } = JSON.parse(
      /** @type {any} JSON.parse reads the buffer as text. */ (Buffer.from(record_bytes)),
    );
    if (!parties.has(partyId) || !isDeepStrictEqual(hearing?.ruleRef, rule.ruleRef)) continue;
    if (
      utcInstantKey(hearing.heldAt) > utcInstantKey(through) ||
      !rule.modes.includes(hearing.mode) ||
      (hearing.disposition === 'EXPRESSLY_DECLINED' && !rule.allowExpressDecline) ||
      !evidenceRefs.some((ref) => ['SIGNED_MINUTES', 'DOCUMENT'].includes(ref.kind)) ||
      hearing.accessRefusals.some(
        ({ ruleRef }) =>
          ruleRef.verification !== 'EVENT_ADOPTED' ||
          !ruleRef.clause.trim() ||
          !policy.ruleRefs.some((ref) => isDeepStrictEqual(ref, ruleRef)),
      )
    )
      throw new ApiError(409, 'PARTY_HEARING_RECORD_INSUFFICIENT');
    parties.delete(partyId);
  }
  if (parties.size) throw new ApiError(409, 'PARTY_HEARING_RECORD_REQUIRED');
}
