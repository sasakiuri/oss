// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Runs on a verified archive snapshot (archive.mjs compare-rules).
import { createHash } from 'node:crypto';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { authorityPayloadDigest } from '../../procedure-validation.mjs';
import { validateRecord } from '../../wire.mjs';
import { readQualificationRows, reportLines } from '../results/printed-results.mjs';
import { candidateChunks, rendererFor } from '../results/result-renderers.mjs';

export function compareArchivedRules(db, reservation, cut, artifact, policyBytes) {
  const policy = validateRecord('QualificationRankingPolicy', parseWireJson(policyBytes));
  if (
    policy.scopeId !== reservation.scope ||
    policy.tieBreaks.includes('REVERSE_SERIES_X10') !== (policy.seriesCount !== null)
  )
    throw new Error('Comparison policy scope or series count differs from the qualification contract');
  const policyDigest = 'sha256:' + createHash('sha256').update(policyBytes).digest('hex');
  const trial = { ...cut, qualification: { policy, digest: policyDigest } };
  const reader = rendererFor(trial);
  const basis = {
    publicationId: reservation.publication,
    edition: reservation.edition,
    scopeId: reservation.scope,
    sourceCutDigest: cut.cutDigest,
    issuedDocumentDigest: artifact.digest,
    issuedRendererDigest: artifact.rendererDigest,
    issuedPolicyDigest: cut.qualification.digest,
    comparisonRendererDigest: reader.digest,
    comparisonPolicyDigest: policyDigest,
  };
  const issued = readQualificationRows(reportLines(candidateChunks(db, reservation.job)));
  const comparison = {
    purpose: 'COMPARISON_ONLY',
    comparisonInputDigest: authorityPayloadDigest(basis),
    ...basis,
    comparisonRuleRef: policy.ruleRef,
    entryCount: issued.size,
  };
  let proposed;
  try {
    proposed = readQualificationRows(reportLines(reader.document(db, reservation, trial)));
  } catch (error) {
    if (
      ![
        'QUALIFICATION_TIE_DECISION_REQUIRED',
        'QUALIFICATION_INNER_TENS_REQUIRED',
        'QUALIFICATION_SERIES_REQUIRED',
      ].includes(error.code)
    )
      throw error;
    return { ...comparison, state: 'UNRESOLVED', reason: error.code, detail: error.message };
  }
  if (issued.size !== proposed.size) throw new Error('Comparison entries differ from the issued edition');
  const changes = [];
  for (const [key, row] of issued) {
    const next = proposed.get(key);
    if (!next || next.resultRevisionId !== row.resultRevisionId || next.sourceDigest !== row.sourceDigest)
      throw new Error('Comparison refers to a different filed result');
    if (row.rank !== next.rank) {
      const { entryId, submissionId, resultRevisionId, sourceDigest, rank: issuedRank } = row;
      changes.push({ entryId, submissionId, resultRevisionId, sourceDigest, issuedRank, comparisonRank: next.rank });
    }
  }
  return { ...comparison, state: 'COMPARED', changes };
}
