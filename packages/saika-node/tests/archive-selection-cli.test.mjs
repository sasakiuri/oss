// SPDX-License-Identifier: Apache-2.0
// Characterizes the archive commands that read selections from an issued final qualification result, end to end
// through `archive.mjs` as an operator runs them: draft-selection, check-selection, compare-ranking-papers and
// selection-withdrawal. The exit status, the printed JSON and its top-level keys are the operator's contract. The
// ledger and its three archives come from support/issued-meet.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { draftArchivedSelection } from '../src/records/archive/archive-selection.mjs';
import { inspectArchive } from '../src/records/archive/archive-snapshot.mjs';

import { runArchive } from './support/archive-cli.mjs';
import { selectionMeet } from './support/issued-meet.mjs';
import { testDirectory } from './support/work-dir.mjs';

const sha256 = (/** @type {Buffer | string} */ bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const keys = (/** @type {object} */ value) => Object.keys(value).sort();
const parse = (/** @type {Buffer} */ bytes) => JSON.parse(bytes.toString());

/** Asserts a refused command: exit 1, no output and the message on stderr. */
function assertRefused(run, message) {
  assert.equal(run.status, 1, run.stdout);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, message);
}

test('an operator reads selections from an issued final qualification result in the archive', async (t) => {
  const meet = await selectionMeet(t);
  const { ruled, issued, corrected } = meet.archives;
  const { entries, first, second, ids, selectionClause } = meet;
  const { decision, papers } = meet.withdrawal;
  const dir = testDirectory(t, 'archive-selection');
  const file = (/** @type {string} */ name, /** @type {Buffer | string} */ bytes) => {
    const path = join(dir, name);
    writeFileSync(path, bytes);
    return path;
  };
  const original = file('original-list.json', papers.original),
    revised = file('revised-list.json', papers.revised);

  // The selection readers print when and which archive they read, but not the workspace or meet.
  const envelope = (archive) => ({ archivedAt: archive.manifest.createdAt, archiveSha256: archive.sha256 });
  const source = (edition) => ({
    publicationId: edition.publicationId,
    candidateId: edition.candidateId,
    scopeId: meet.scopeId,
    edition: edition.receipt.edition,
    documentDigest: edition.artifact.digest,
    sourceCutDigest: edition.candidate.result.sourceCutDigest,
  });
  const revision = (key, edition = first) => edition.rows[key].resultRevisionId;
  const ruling = (state) => ({
    decisionId: decision.decisionId,
    decisionDigest: digest(decision),
    state,
    publicationId: first.publicationId,
    revisedListDigest: sha256(papers.revised),
    authority: decision.authority,
  });
  /** The list the records office drafts from the first edition for a final whose opening rule starts at zero. */
  const drafted = {
    publicationId: first.publicationId,
    scopeId: meet.scopeId,
    documentDigest: first.artifact.digest,
    selectionRoundId: ids.otherFinalRoundId,
    entryIds: [entries.a, entries.b],
    nextRound: {
      roundId: ids.otherFinalRoundId,
      openingScores: [
        { entryId: entries.a, initialScoreX10: 0 },
        { entryId: entries.b, initialScoreX10: 0 },
      ],
    },
  };
  const draftedList = file('drafted-list.json', JSON.stringify(drafted));
  const archivedStatus = (head, statusRevision, currentStatus) => ({
    headPublicationId: head.publicationId,
    headState: 'CURRENT',
    statusRevision,
    currentStatus,
  });
  /** How a filed list of `keysInList` compares with the ranks of `edition` before any opening scores. */
  function assessment(bytes, keysInList, edition = first) {
    return {
      publicationId: edition.publicationId,
      scopeId: meet.scopeId,
      edition: edition.receipt.edition,
      issuedDocumentDigest: edition.artifact.digest,
      sourceCutDigest: edition.candidate.result.sourceCutDigest,
      filedListDigest: sha256(bytes),
      filedRoundId: parse(Buffer.from(bytes)).selectionRoundId,
      ruleRef: selectionClause,
      places: 2,
      ranked: 5,
      submitted: 2,
      filedResultRevisions: keysInList.map((key) => ({
        entryId: entries[key],
        resultRevisionId: revision(key, edition),
      })),
    };
  }
  /** Opening scores of a consistent list of A and B, carried or started at zero. */
  const openingScores = (roundId, method) => ({
    roundId,
    method,
    ruleRef: selectionClause,
    rows: ['a', 'b'].map((key) => {
      const issuedTotalX10 = meet.scores[key].totalX10,
        initial = method === 'START_AT_ZERO' ? 0 : issuedTotalX10;
      return {
        entryId: entries[key],
        resultRevisionId: revision(key),
        issuedTotalX10,
        initialScoreX10: initial,
        expectedInitialScoreX10: initial,
      };
    }),
  });
  const consistentOriginal = {
    ...assessment(papers.original, ['a', 'b']),
    state: 'CONSISTENT_WITH_ISSUED_RANKS',
    openingScores: openingScores(ids.finalRoundId, 'CARRY_ISSUED_TOTAL'),
  };
  // C was third, so the ruling's revised list no longer matches the two issued places by itself.
  const differingRevised = { ...assessment(papers.revised, ['b', 'c']), state: 'FILED_LIST_DIFFERS' };

  await t.test('draft-selection drafts a final from the issued ranks and its adopted opening rule', async () => {
    const run = await runArchive(
      'draft-selection',
      issued.path,
      first.publicationId,
      ids.otherFinalRoundId,
      '--sha256',
      issued.sha256,
    );
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.deepEqual(keys(run.output), [
      'archiveSha256',
      'archivedAt',
      'candidateId',
      'documentDigest',
      'edition',
      'list',
      'openingRule',
      'places',
      'publicationId',
      'ruleRef',
      'scopeId',
      'sourceCutDigest',
      'sourceRevisions',
      'state',
    ]);
    assert.deepEqual(run.output, {
      ...envelope(issued),
      ...source(first),
      state: 'DRAFT',
      list: drafted,
      ruleRef: selectionClause,
      places: 2,
      openingRule: { roundId: ids.otherFinalRoundId, method: 'START_AT_ZERO', ruleRef: selectionClause },
      sourceRevisions: [revision('a'), revision('b')],
    });
  });

  await t.test('a confirmed withdrawal reuses only the edition already checked on this snapshot', async (t) => {
    async function review(archive, publicationId) {
      const { report } = await inspectArchive(archive.path, archive.sha256, (db, identity) => {
        const prepare = t.mock.method(db, 'prepare');
        const result = draftArchivedSelection(db, identity, publicationId, ids.finalRoundId);
        const queries = prepare.mock.calls.map(({ arguments: [sql] }) => sql);
        return {
          result,
          tables: queries.filter((sql) => sql.includes('FROM candidate_artifact_chunks')).length,
          bundles: queries.filter((sql) => sql.includes("kind='procedure-bundles'")).length,
        };
      });
      return report;
    }
    const current = await review(issued, first.publicationId);
    assert.equal(current.result.state, 'FILED_SELECTION');
    // Verify the artifact and decode the ranks once each. Read the edition's and the ruling's rules separately.
    assert.equal(current.tables, 2);
    assert.equal(current.bundles, 2);
    const replacement = await review(corrected, second.publicationId);
    assert.equal(replacement.result.state, 'OFFICIAL_REVIEW_REQUIRED');
    assert.equal(replacement.result.withdrawalRuling.state, 'REVIEW_REQUIRED');
    assert.equal(replacement.tables, 4);
  });

  await t.test('draft-selection returns the list of a confirmed withdrawal ruling for its final', async () => {
    const run = await runArchive('draft-selection', issued.path, first.publicationId, ids.finalRoundId);
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.output, {
      ...envelope(issued),
      ...source(first),
      state: 'FILED_SELECTION',
      list: parse(papers.revised),
      ruleRef: selectionClause,
      places: 2,
      openingRule: { roundId: ids.finalRoundId, method: 'CARRY_ISSUED_TOTAL', ruleRef: selectionClause },
      sourceRevisions: [revision('b'), revision('c')],
      withdrawalRuling: ruling('CONFIRMED'),
    });
  });

  await t.test(
    'draft-selection asks for official review without an opening rule, a confirmed ruling or a current source',
    async () => {
      const noRule = await runArchive('draft-selection', issued.path, first.publicationId, ids.qualificationRoundId);
      assert.equal(noRule.status, 2, noRule.stderr);
      assert.deepEqual(noRule.output, {
        ...envelope(issued),
        ...source(first),
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'NO_ADOPTED_OPENING_SCORE_RULE',
        roundId: ids.qualificationRoundId,
      });

      const unconfirmed = await runArchive('draft-selection', ruled.path, first.publicationId, ids.finalRoundId);
      assert.equal(unconfirmed.status, 2, unconfirmed.stderr);
      assert.deepEqual(unconfirmed.output, {
        ...envelope(ruled),
        ...source(first),
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'SELECTION_WITHDRAWAL_REVIEW_REQUIRED',
        withdrawalRuling: ruling('AWAITING_CONFIRMATION'),
      });

      const superseded = await runArchive(
        'draft-selection',
        corrected.path,
        first.publicationId,
        ids.otherFinalRoundId,
      );
      assert.equal(superseded.status, 2, superseded.stderr);
      assert.deepEqual(superseded.output, {
        ...envelope(corrected),
        ...source(first),
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'SELECTION_SOURCE_NOT_CURRENT',
        headPublicationId: second.publicationId,
        headState: 'CURRENT',
      });

      assertRefused(
        await runArchive('draft-selection', issued.path, second.publicationId, ids.otherFinalRoundId),
        'Archived publication: no issued results for ' + second.publicationId,
      );
    },
  );

  await t.test('check-selection compares a filed list with the issued ranks and opening scores', async () => {
    const consistent = await runArchive('check-selection', issued.path, original, '--sha256', issued.sha256);
    assert.equal(consistent.status, 0, consistent.stderr);
    assert.deepEqual(keys(consistent.output), [...keys(envelope(issued)), ...keys(consistentOriginal)].sort());
    assert.deepEqual(consistent.output, { ...envelope(issued), ...consistentOriginal });

    const differs = await runArchive('check-selection', issued.path, revised);
    assert.equal(differs.status, 2, differs.stderr);
    assert.deepEqual(differs.output, { ...envelope(issued), ...differingRevised });

    assertRefused(
      await runArchive(
        'check-selection',
        issued.path,
        file('other-document.json', JSON.stringify({ ...drafted, documentDigest: second.artifact.digest })),
      ),
      'Archived publication: selection list cites a different scope or issued document',
    );
  });

  await t.test(
    'check-selection --check-current accepts the list of the current ruling and the current edition',
    async () => {
      const ruled = await runArchive('check-selection', issued.path, revised, '--check-current');
      assert.equal(ruled.status, 0, ruled.stderr);
      assert.deepEqual(keys(ruled.output), [
        'archiveSha256',
        'archivedAt',
        'archivedStatus',
        'filedAssessment',
        'filedListDigest',
        'state',
        'withdrawalRuling',
      ]);
      assert.deepEqual(ruled.output, {
        ...envelope(issued),
        filedListDigest: sha256(papers.revised),
        filedAssessment: differingRevised,
        archivedStatus: archivedStatus(first, '1', 'CURRENT'),
        withdrawalRuling: ruling('CONFIRMED'),
        state: 'CONSISTENT_WITH_FILED_RULING',
      });

      // Without a ruling for its final, a list with no destination run is the assessment plus the status.
      const current = await runArchive('check-selection', issued.path, draftedList, '--check-current');
      assert.equal(current.status, 0, current.stderr);
      assert.deepEqual(current.output, {
        ...envelope(issued),
        ...assessment(JSON.stringify(drafted), ['a', 'b']),
        state: 'CONSISTENT_WITH_ISSUED_RANKS',
        openingScores: openingScores(ids.otherFinalRoundId, 'START_AT_ZERO'),
        archivedStatus: archivedStatus(first, '1', 'CURRENT'),
      });
    },
  );

  await t.test(
    'check-selection --check-current asks for official review of rulings, runs and replaced sources',
    async () => {
      const withRun = JSON.stringify({ ...drafted, nextRound: { ...drafted.nextRound, runId: ids.finalRunId } });
      const run = await runArchive('check-selection', issued.path, file('run-list.json', withRun), '--check-current');
      assert.equal(run.status, 2, run.stderr);
      assert.deepEqual(run.output, {
        ...envelope(issued),
        filedListDigest: sha256(withRun),
        filedAssessment: {
          ...assessment(withRun, ['a', 'b']),
          state: 'CONSISTENT_WITH_ISSUED_RANKS',
          openingScores: openingScores(ids.otherFinalRoundId, 'START_AT_ZERO'),
        },
        archivedStatus: archivedStatus(first, '1', 'CURRENT'),
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'FILED_DESTINATION_RUN_UNCONFIRMED',
        filedRunId: ids.finalRunId,
      });

      const differs = await runArchive('check-selection', issued.path, original, '--check-current');
      assert.equal(differs.status, 2, differs.stderr);
      assert.deepEqual(differs.output, {
        ...envelope(issued),
        filedListDigest: sha256(papers.original),
        filedAssessment: consistentOriginal,
        archivedStatus: archivedStatus(first, '1', 'CURRENT'),
        withdrawalRuling: ruling('CONFIRMED'),
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'FILED_SELECTION_DIFFERS_FROM_RULING',
      });

      const unconfirmed = await runArchive('check-selection', ruled.path, revised, '--check-current');
      assert.equal(unconfirmed.status, 2, unconfirmed.stderr);
      assert.deepEqual(unconfirmed.output, {
        ...envelope(ruled),
        filedListDigest: sha256(papers.revised),
        filedAssessment: differingRevised,
        archivedStatus: archivedStatus(first, '1', 'CURRENT'),
        withdrawalRuling: ruling('AWAITING_CONFIRMATION'),
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'SELECTION_WITHDRAWAL_REVIEW_REQUIRED',
      });

      // The correction made the first edition REVIEW_REQUIRED (status revision 2) before the second replaced it (3).
      const replaced = await runArchive('check-selection', corrected.path, revised, '--check-current');
      assert.equal(replaced.status, 2, replaced.stderr);
      assert.deepEqual(replaced.output, {
        ...envelope(corrected),
        filedListDigest: sha256(papers.revised),
        filedAssessment: differingRevised,
        archivedStatus: archivedStatus(second, '3', 'SUPERSEDED'),
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'FILED_SELECTION_SOURCE_REPLACED',
        latestAssessment: { ...assessment(papers.revised, ['b', 'c'], second), state: 'FILED_LIST_DIFFERS' },
      });
    },
  );

  const team = (bytes, index) => parse(bytes).teams[index];
  /** One individual row of an issued table as the ranking comparison prints it. */
  const row = (key, edition, rank) => ({
    entryId: entries[key],
    submissionId: edition.submissionId,
    resultRevisionId: revision(key, edition),
    sourceDigest: edition.rows[key].qualification.sourceDigest,
    rank,
    reportedTotal: edition.rows[key].reportedResult,
  });
  // The correction moved D above C and broke the D/E tie. Rows follow the first edition's table, where tied
  // entries are in the order of their IDs.
  const [firstTied, secondTied] = ['d', 'e'].sort((x, y) => (entries[x] < entries[y] ? -1 : 1));
  const after = { c: 4, d: 3, e: 5 };
  const rankingImpact = {
    state: 'PAPERS_COMPARED',
    originalPaperDigest: sha256(meet.teamPapers.original),
    revisedPaperDigest: sha256(meet.teamPapers.revised),
    individuals: ['c', firstTied, secondTied].map((key) => ({
      entryId: entries[key],
      before: row(key, first, key === 'c' ? 3 : 4),
      after: row(key, second, after[key]),
    })),
    teams: [
      {
        teamId: 'West',
        before: team(meet.teamPapers.original, 1),
        after: team(meet.teamPapers.revised, 1),
        affectedEntries: [entries.c, entries.d],
      },
    ],
    incompleteTeams: [],
  };

  await t.test('compare-ranking-papers compares the team papers of a replaced edition', async () => {
    const teams = [
      file('original-teams.json', meet.teamPapers.original),
      file('revised-teams.json', meet.teamPapers.revised),
    ];
    const register = file('selection-register.json', meet.selectionRegister);
    const run = await runArchive(
      'compare-ranking-papers',
      corrected.path,
      original,
      ...teams,
      '--selection-register',
      register,
    );
    // Every outcome of this command is a review: the comparison supports the officials' decision.
    assert.equal(run.status, 2, run.stderr);
    assert.deepEqual(keys(run.output), [
      'archiveSha256',
      'archivedAt',
      'archivedStatus',
      'filedAssessment',
      'filedListDigest',
      'latestAssessment',
      'rankingImpact',
      'reason',
      'state',
    ]);
    const { west } = meet.selections;
    assert.deepEqual(run.output, {
      ...envelope(corrected),
      filedListDigest: sha256(papers.original),
      filedAssessment: consistentOriginal,
      archivedStatus: archivedStatus(second, '3', 'SUPERSEDED'),
      state: 'OFFICIAL_REVIEW_REQUIRED',
      reason: 'FILED_SELECTION_SOURCE_REPLACED',
      latestAssessment: {
        ...assessment(papers.original, ['a', 'b'], second),
        state: 'CONSISTENT_WITH_ISSUED_RANKS',
        openingScores: openingScores(ids.finalRoundId, 'CARRY_ISSUED_TOTAL'),
      },
      rankingImpact: {
        reviewedSelectionCount: 2,
        affectedSelections: [
          {
            selectionId: west.selectionId,
            source: west.paper,
            commencement: { status: 'UNKNOWN' },
            affectedEntries: [entries.c],
            affectedTeams: ['West'],
            affectedParents: [],
          },
        ],
        ...rankingImpact,
      },
    });

    // Without a selection register the impact covers the papers only.
    const papersOnly = await runArchive('compare-ranking-papers', corrected.path, original, ...teams);
    assert.equal(papersOnly.status, 2, papersOnly.stderr);
    assert.deepEqual(papersOnly.output.rankingImpact, rankingImpact);
  });

  await t.test(
    'compare-ranking-papers needs a replacement edition and team papers that cite both editions',
    async () => {
      const originalTeams = file('original-teams.json', meet.teamPapers.original);
      const run = await runArchive('compare-ranking-papers', issued.path, original, originalTeams, originalTeams);
      assert.equal(run.status, 2, run.stderr);
      // Unlike the other reviews of a current check, this one omits the top-level filedListDigest.
      assert.deepEqual(keys(run.output), [
        'archiveSha256',
        'archivedAt',
        'archivedStatus',
        'filedAssessment',
        'reason',
        'state',
      ]);
      assert.deepEqual(run.output, {
        ...envelope(issued),
        filedAssessment: consistentOriginal,
        archivedStatus: archivedStatus(first, '1', 'CURRENT'),
        state: 'OFFICIAL_REVIEW_REQUIRED',
        reason: 'NO_REPLACEMENT_FINAL_EDITION',
      });

      const revisedTeams = file('revised-teams.json', meet.teamPapers.revised);
      assertRefused(
        await runArchive('compare-ranking-papers', corrected.path, original, revisedTeams, revisedTeams),
        'Team paper cites a different scope or issued document',
      );
    },
  );

  /** The withdrawal register entry as the archive reads it back, with the ruling's current state. */
  const withdrawal = (archive, state, noticeState, effectStatus) => ({
    ...envelope(archive),
    entryId: entries.a,
    originalListDigest: sha256(papers.original),
    revisedListDigest: sha256(papers.revised),
    withdrawalDigest: sha256(papers.withdrawal),
    roundStatusDigest: sha256(papers.status),
    eventId: ids.eventId,
    scopeId: meet.scopeId,
    roundId: ids.finalRoundId,
    meetId: meet.meetId,
    publicationId: first.publicationId,
    issuedDocumentDigest: first.artifact.digest,
    sourceCutDigest: first.candidate.result.sourceCutDigest,
    previousDecisionId: null,
    receiptNumber: meet.withdrawal.receipt.receiptNumber,
    enteredAt: meet.withdrawal.receipt.enteredAt,
    deadline: meet.bundle.deadlinePolicies[0],
    filingTime: 'TIMELY',
    ruleRef: meet.withdrawalClause,
    replacement: 'NEXT_ISSUED_RANK',
    roundStatus: parse(papers.status),
    outcome: { state: 'SUBSTITUTE_VERIFIED', entryId: entries.c, issuedRank: 3 },
    decisionId: decision.decisionId,
    caseId: meet.withdrawal.caseId,
    papers: {
      withdrawal: parse(papers.withdrawal),
      originalEntries: [entries.a, entries.b],
      revisedEntries: [entries.b, entries.c],
    },
    state,
    decisionDigest: digest(decision),
    authority: decision.authority,
    evidenceCutDigest: decision.proposal.evidenceCutDigest,
    noticeState,
    effectStatus,
  });

  await t.test('selection-withdrawal confirms a served and applied ruling on the current edition', async () => {
    const run = await runArchive('selection-withdrawal', issued.path, decision.decisionId, '--sha256', issued.sha256);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stderr, '');
    assert.deepEqual(keys(run.output), keys(withdrawal(issued, 'CONFIRMED', 'RECIPIENTS_CONFIRMED', 'APPLIED')));
    assert.ok(!('workspaceId' in run.output));
    assert.deepEqual(run.output, withdrawal(issued, 'CONFIRMED', 'RECIPIENTS_CONFIRMED', 'APPLIED'));
  });

  await t.test(
    'selection-withdrawal awaits service and application, and reviews a ruling on a replaced edition',
    async () => {
      const pending = await runArchive('selection-withdrawal', ruled.path, decision.decisionId);
      assert.equal(pending.status, 2, pending.stderr);
      assert.deepEqual(
        pending.output,
        withdrawal(ruled, 'AWAITING_CONFIRMATION', 'PENDING', 'MANUAL_RECONCILIATION_REQUIRED'),
      );

      const replaced = await runArchive('selection-withdrawal', corrected.path, decision.decisionId);
      assert.equal(replaced.status, 2, replaced.stderr);
      assert.deepEqual(replaced.output, withdrawal(corrected, 'REVIEW_REQUIRED', 'RECIPIENTS_CONFIRMED', 'APPLIED'));

      // A case ID is not an issued decision.
      assertRefused(
        await runArchive('selection-withdrawal', issued.path, meet.withdrawal.caseId),
        'Issued decision unavailable',
      );
    },
  );
});
