// SPDX-License-Identifier: MIT
// @ts-check
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readNativePublicationHead } from '../../publication-source.mjs';
import { RecordIntegrityError, validateRecord } from '../../wire.mjs';
import { latestRoundWithdrawal } from '../procedures/filed-selection-withdrawal.mjs';
import { readQualificationRows, reportLines } from '../results/qualification-table.mjs';
import { candidateChunks } from '../results/result-candidates.mjs';

import { assessSelection, readIssuedPublication, readSelectionTerms } from './archive-publication.mjs';
import { compareRankingPapers } from './archive-ranking-papers.mjs';
import { readFiledSelectionPapers } from './archive-selection-dependencies.mjs';
import { draftRankedSelection, reviewFiledSelection } from './archived-selection.mjs';

function rulingReference({ decisionId, decisionDigest, state, publicationId, revisedListDigest, authority }) {
  return { decisionId, decisionDigest, state, publicationId, revisedListDigest, authority };
}

export function draftArchivedSelection(db, identity, publicationId, roundId) {
  const { r, cut, artifact, rules } = readIssuedPublication(db, identity, publicationId);
  if (cut.purpose !== 'FINAL_RESULTS')
    throw new RecordIntegrityError('Archived publication: a selection draft requires issued final standings');
  const head = readNativePublicationHead(db, identity.workspaceId, publicationId);
  const source = {
    publicationId,
    candidateId: r.candidate,
    scopeId: r.scope,
    edition: r.edition,
    documentDigest: artifact.digest,
    sourceCutDigest: cut.cutDigest,
  };
  if (!head || head.head !== publicationId || head.state !== 'CURRENT')
    return {
      ...source,
      state: 'OFFICIAL_REVIEW_REQUIRED',
      reason: 'SELECTION_SOURCE_NOT_CURRENT',
      headPublicationId: head?.head ?? null,
      headState: head?.state ?? null,
    };
  const terms = readSelectionTerms(db, r, cut, rules);
  if (!terms) return { ...source, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'NO_ADOPTED_SELECTION_TERMS' };
  const rows = readQualificationRows(reportLines(candidateChunks(db, r.job)));
  const withdrawal = latestRoundWithdrawal(db, identity, r.scope, roundId);
  if (withdrawal) {
    const withdrawalRuling = rulingReference(withdrawal.report);
    if (withdrawalRuling.state !== 'CONFIRMED' || withdrawalRuling.publicationId !== publicationId)
      return {
        ...source,
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'SELECTION_WITHDRAWAL_REVIEW_REQUIRED',
        withdrawalRuling,
      };
    const list = withdrawal.revisedList;
    return {
      ...source,
      state: 'FILED_SELECTION',
      list,
      ruleRef: terms.ruleRef,
      places: terms.places,
      openingRule: terms.openingScoreRules?.find((rule) => rule.roundId === roundId) ?? null,
      sourceRevisions: reviewFiledSelection(rows.values(), terms.places, list.entryIds).filedResultRevisions.map(
        (entry) => entry.resultRevisionId,
      ),
      withdrawalRuling,
    };
  }
  const draft = draftRankedSelection(rows.values(), terms, roundId);
  if (draft.state !== 'DRAFT') return { ...source, ...draft };
  const list = validateRecord('FiledSelectionList', {
    publicationId,
    scopeId: r.scope,
    documentDigest: artifact.digest,
    selectionRoundId: roundId,
    entryIds: draft.entryIds,
    nextRound: draft.nextRound,
  });
  return {
    ...source,
    state: draft.state,
    list,
    ruleRef: terms.ruleRef,
    places: terms.places,
    openingRule: draft.openingRule,
    sourceRevisions: draft.sourceRevisions,
  };
}

export function checkArchivedSelection(db, identity, listBytes, checkCurrent = false, teamPapers, selectionRegister) {
  const list = validateRecord('FiledSelectionList', parseWireJson(listBytes));
  const filedListDigest = 'sha256:' + createHash('sha256').update(listBytes).digest('hex');
  const original = readIssuedPublication(db, identity, list.publicationId);
  if (original.r.scope !== list.scopeId || original.artifact.digest !== list.documentDigest)
    throw new RecordIntegrityError('Archived publication: selection list cites a different scope or issued document');
  const originalRows = teamPapers && readQualificationRows(reportLines(candidateChunks(db, original.r.job)));
  const filedAssessment = assessSelection(db, list, original, filedListDigest, originalRows);
  if (!checkCurrent) return filedAssessment;
  const head = readNativePublicationHead(db, identity.workspaceId, list.publicationId);
  if (!head)
    return {
      filedListDigest,
      filedAssessment,
      state: 'OFFICIAL_REVIEW_REQUIRED',
      reason: 'ARCHIVED_PUBLICATION_STATUS_UNKNOWN',
    };
  const archivedStatus = {
    headPublicationId: head.head,
    headState: head.state,
    statusRevision: head.revision,
    currentStatus: head.head === list.publicationId ? head.state : 'SUPERSEDED',
  };
  if (head.state !== 'CURRENT')
    return {
      filedListDigest,
      filedAssessment,
      archivedStatus,
      state: 'OFFICIAL_REVIEW_REQUIRED',
      reason: head.state === 'REVIEW_REQUIRED' ? 'ARCHIVED_PUBLICATION_UNDER_REVIEW' : 'NO_CURRENT_ISSUED_STANDINGS',
    };
  if (head.head === list.publicationId) {
    if (teamPapers)
      return {
        filedAssessment,
        archivedStatus,
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'NO_REPLACEMENT_FINAL_EDITION',
      };
    const roundId = list.selectionRoundId ?? list.nextRound?.roundId;
    const withdrawal = latestRoundWithdrawal(db, identity, list.scopeId, roundId);
    if (!withdrawal) {
      if (list.nextRound?.runId && filedAssessment.state === 'CONSISTENT_WITH_ISSUED_RANKS')
        return {
          filedListDigest,
          filedAssessment,
          archivedStatus,
          state: 'OFFICIAL_REVIEW_REQUIRED',
          reason: 'FILED_DESTINATION_RUN_UNCONFIRMED',
          filedRunId: list.nextRound.runId,
        };
      return { ...filedAssessment, archivedStatus };
    }
    const withdrawalRuling = rulingReference(withdrawal.report);
    const basis = { filedListDigest, filedAssessment, archivedStatus, withdrawalRuling };
    if (!roundId) return { ...basis, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'FILED_SELECTION_ROUND_REQUIRED' };
    if (withdrawalRuling.state !== 'CONFIRMED' || withdrawalRuling.publicationId !== list.publicationId)
      return { ...basis, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'SELECTION_WITHDRAWAL_REVIEW_REQUIRED' };
    if (!isDeepStrictEqual(list, withdrawal.revisedList))
      return { ...basis, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'FILED_SELECTION_DIFFERS_FROM_RULING' };
    return { ...basis, state: 'CONSISTENT_WITH_FILED_RULING' };
  }
  const latest = readIssuedPublication(db, identity, head.head);
  if (latest.r.scope !== list.scopeId)
    throw new RecordIntegrityError('Archived publication: the archived head belongs to a different scope');
  const pending = { filedListDigest, filedAssessment, archivedStatus, state: 'OFFICIAL_REVIEW_REQUIRED' };
  if (latest.cut.purpose !== 'FINAL_RESULTS') return { ...pending, reason: 'ARCHIVED_HEAD_IS_NOT_FINAL' };
  const latestRows = teamPapers && readQualificationRows(reportLines(candidateChunks(db, latest.r.job)));
  const latestAssessment = assessSelection(db, list, latest, filedListDigest, latestRows);
  return {
    ...pending,
    reason: 'FILED_SELECTION_SOURCE_REPLACED',
    latestAssessment,
    ...(teamPapers && {
      rankingImpact: compareRankingPapers(
        { rows: originalRows, assessment: filedAssessment },
        { rows: latestRows, assessment: latestAssessment },
        teamPapers,
        selectionRegister && readFiledSelectionPapers(db, identity, selectionRegister),
      ),
    }),
  };
}
