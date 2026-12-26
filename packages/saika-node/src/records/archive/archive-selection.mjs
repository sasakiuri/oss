// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The selection draft runs on a verified archive snapshot and on the live ledger (advancement); the selection checks
// run on snapshots (archive.mjs).
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { RecordIntegrityError, validateRecord } from '../../wire.mjs';
import { readNativePublicationHead } from '../results/native-publication-reader.mjs';

import { assessSelection, readIssuedPublication } from './archive-publication.mjs';
import { compareRankingPapers } from './archive-ranking-papers.mjs';
import { readFiledSelectionPapers } from './archive-selection-dependencies.mjs';
import { latestRoundWithdrawal } from './archive-selection-withdrawal.mjs';
import { draftRankedSelection, reviewFiledSelection } from './archived-selection.mjs';

/**
 * @typedef {import('./archived-selection.mjs').Terms} Terms
 * @typedef {import('./archived-selection.mjs').FiledList} FiledList
 * @typedef {import('./archived-selection.mjs').RankedDraft} RankedDraft
 * @typedef {{decisionId:string,decisionDigest:string,state:string,publicationId:string,
 *   revisedListDigest:string,authority:import('@sasakiuri/saika-protocol/v3').AuthorityRecord}} Ruling
 * @typedef {{publicationId:string,candidateId:string,scopeId:string,edition:string,
 *   documentDigest:string,sourceCutDigest:string}} SelectionSource
 * @typedef {Pick<Terms,'places'|'ruleRef'> & {list:FiledList,sourceRevisions:(string|null)[]}} Selection
 * @typedef {Selection & {state:'DRAFT',openingRule:RankedDraft['openingRule']}} Draft
 * @typedef {Selection & {state:'FILED_SELECTION',withdrawalRuling:Ruling,openingRule:RankedDraft['openingRule']|null}} FiledSelection
 * @typedef {import('./archived-selection.mjs').RankReview & {
 *   headPublicationId?: string|null, headState?:string|null, withdrawalRuling?:Ruling
 * }} SelectionReview
 */

/** @returns {Ruling} */
function rulingReference({ decisionId, decisionDigest, state, publicationId, revisedListDigest, authority }) {
  return { decisionId, decisionDigest, state, publicationId, revisedListDigest, authority };
}

/** @returns {SelectionSource & (SelectionReview | Draft | FiledSelection)} */
export function draftArchivedSelection(db, identity, publicationId, roundId) {
  const issued = readIssuedPublication(db, identity, publicationId);
  const { r, cut, artifact } = issued;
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
  if (head?.currentStatus !== 'CURRENT')
    return {
      ...source,
      state: 'OFFICIAL_REVIEW_REQUIRED',
      reason: 'SELECTION_SOURCE_NOT_CURRENT',
      headPublicationId: head?.head ?? null,
      headState: head?.state ?? null,
    };
  const terms = issued.selectionTerms();
  if (!terms) return { ...source, state: 'OFFICIAL_REVIEW_REQUIRED', reason: 'NO_ADOPTED_SELECTION_TERMS' };
  const rows = issued.rows();
  const withdrawal = latestRoundWithdrawal(db, identity, r.scope, roundId, issued);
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

/** Check the filed paper against its source before reviewing its selection or reading the ranking rows. */
function readFiledList(db, identity, listBytes) {
  const list = validateRecord('FiledSelectionList', parseWireJson(listBytes));
  const filedListDigest = 'sha256:' + createHash('sha256').update(listBytes).digest('hex');
  const original = readIssuedPublication(db, identity, list.publicationId);
  if (original.r.scope !== list.scopeId || original.artifact.digest !== list.documentDigest)
    throw new RecordIntegrityError('Archived publication: selection list cites a different scope or issued document');
  return { list, filedListDigest, original };
}

/**
 * The archived head of the filed list's publication series, or the review report when the series has no current
 * head to compare with.
 */
function readArchivedHead(db, identity, { list, filedListDigest, filedAssessment }) {
  const head = readNativePublicationHead(db, identity.workspaceId, list.publicationId);
  if (!head)
    return {
      review: {
        filedListDigest,
        filedAssessment,
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'ARCHIVED_PUBLICATION_STATUS_UNKNOWN',
      },
    };
  const archivedStatus = {
    headPublicationId: head.head,
    headState: head.state,
    statusRevision: head.revision,
    currentStatus: head.currentStatus,
  };
  if (head.state !== 'CURRENT')
    return {
      review: {
        filedListDigest,
        filedAssessment,
        archivedStatus,
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: head.state === 'REVIEW_REQUIRED' ? 'ARCHIVED_PUBLICATION_UNDER_REVIEW' : 'NO_CURRENT_ISSUED_STANDINGS',
      },
    };
  return { head, archivedStatus };
}

/** The issued edition that replaced the filed list's publication as the head of its series. */
function readReplacement(db, identity, list, head) {
  const latest = readIssuedPublication(db, identity, head.head);
  if (latest.r.scope !== list.scopeId)
    throw new RecordIntegrityError('Archived publication: the archived head belongs to a different scope');
  return latest;
}

/**
 * Checks a filed selection list against the issued edition it cites and, with `checkCurrent`, against the current
 * archived standings and any withdrawal ruling for its round (`archive.mjs check-selection`).
 */
export function checkArchivedSelection(db, identity, listBytes, checkCurrent = false) {
  const { list, filedListDigest, original } = readFiledList(db, identity, listBytes);
  const filedAssessment = assessSelection(list, original, filedListDigest);
  if (!checkCurrent) return filedAssessment;
  const { review, head, archivedStatus } = readArchivedHead(db, identity, { list, filedListDigest, filedAssessment });
  if (review) return review;
  if (head.head === list.publicationId) {
    const roundId = list.selectionRoundId ?? list.nextRound?.roundId;
    const withdrawal = latestRoundWithdrawal(db, identity, list.scopeId, roundId, original);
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
  const latest = readReplacement(db, identity, list, head);
  const pending = { filedListDigest, filedAssessment, archivedStatus, state: 'OFFICIAL_REVIEW_REQUIRED' };
  if (latest.cut.purpose !== 'FINAL_RESULTS') return { ...pending, reason: 'ARCHIVED_HEAD_IS_NOT_FINAL' };
  const latestAssessment = assessSelection(list, latest, filedListDigest);
  return { ...pending, reason: 'FILED_SELECTION_SOURCE_REPLACED', latestAssessment };
}

/**
 * Compares the team papers filed with a selection under the edition it cites and under the final edition that
 * replaced it, with the selection papers indexed by `selectionRegister` (`archive.mjs compare-ranking-papers`).
 */
export function compareArchivedRankingPapers(db, identity, listBytes, teamPapers, selectionRegister) {
  const { list, filedListDigest, original } = readFiledList(db, identity, listBytes);
  const originalRows = original.rows();
  const filedAssessment = assessSelection(list, original, filedListDigest);
  const { review, head, archivedStatus } = readArchivedHead(db, identity, { list, filedListDigest, filedAssessment });
  if (review) return review;
  if (head.head === list.publicationId)
    return {
      filedAssessment,
      archivedStatus,
      state: 'OFFICIAL_REVIEW_REQUIRED',
      reason: 'NO_REPLACEMENT_FINAL_EDITION',
    };
  const latest = readReplacement(db, identity, list, head);
  const pending = { filedListDigest, filedAssessment, archivedStatus, state: 'OFFICIAL_REVIEW_REQUIRED' };
  if (latest.cut.purpose !== 'FINAL_RESULTS') return { ...pending, reason: 'ARCHIVED_HEAD_IS_NOT_FINAL' };
  const latestRows = latest.rows();
  const latestAssessment = assessSelection(list, latest, filedListDigest);
  return {
    ...pending,
    reason: 'FILED_SELECTION_SOURCE_REPLACED',
    latestAssessment,
    rankingImpact: compareRankingPapers(
      { rows: originalRows, assessment: filedAssessment },
      { rows: latestRows, assessment: latestAssessment },
      teamPapers,
      selectionRegister && readFiledSelectionPapers(db, identity, selectionRegister),
    ),
  };
}
