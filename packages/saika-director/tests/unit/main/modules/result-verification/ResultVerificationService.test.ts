import { describe, expect, it, vi } from 'vitest';

import { OfficialSigningPolicy, type IOfficialSigningPolicy, type SigningActor } from '@/main/modules/official-signing';
import { VerifiedResultPublicationReadiness } from '@/main/modules/result-publication/infra/VerifiedResultPublicationReadiness';
import {
  ResultVerificationService,
  ResultVerificationSourceRegistry,
  type ITeamResultVerificationReadiness,
} from '@/main/modules/result-verification';
import { QualificationResultVerificationSource } from '@/main/modules/result-verification/infra/QualificationResultVerificationSource';
import { SqliteResultVerificationRepository } from '@/main/modules/result-verification/infra/SqliteResultVerificationRepository';
import type { IResultVerificationRepository } from '@/main/modules/result-verification/domain/IResultVerificationRepository';
import type { ResultListApprovalEntry } from '@/main/modules/result-verification/domain/ResultListApprovalEntry';
import type { ResultVerificationCheck } from '@/main/modules/result-verification/domain/ResultVerificationCheck';

import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';
import type { RankedResultDto } from '@/shared/ipc/contracts';
import { manualSigning } from '../../../../helpers/officialSigning';
import { migratedDatabase } from '../../../../helpers/database';
import { eventsOf } from '../../../../helpers/eventDefinitions';
import { UnsupportedTeamResultVerificationReadiness } from '../../../../helpers/resultCollaborators';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const RESULT_ONE_ID = '22222222-2222-4222-8222-222222222222';
const RESULT_TWO_ID = '33333333-3333-4333-8333-333333333333';
const TEAM_RUN_ID = '44444444-4444-4444-8444-444444444444';

function rankedResult(props: {
  id: string;
  participantId: string;
  rank: number;
  revision: string;
  decisionCount?: number;
}): RankedResultDto {
  return {
    id: props.id,
    participantId: props.participantId,
    rank: props.rank,
    playerName: `Athlete ${props.rank}`,
    familyName: `Athlete ${props.rank}`,
    affiliation: 'Team',
    relayNumber: 1,
    seriesScores: [100],
    baseTotalScore: 100,
    totalScore: 100,
    scoreAdjustment: 0,
    deductionTotal: 0,
    remarks: [],
    entryStatus: 'COMPETING',
    classificationCode: null,
    decisionCount: props.decisionCount ?? 0,
    projectionIssues: [],
    evidenceSummary: {
      expectedShots: 10,
      linkedShots: 10,
      independentDecimalShots: 10,
      innerTenClassifiedShots: 10,
      scoreConflicts: 0,
    },
    revision: props.revision,
    confirmedAt: '2026-08-28T00:00:00.000Z',
    status: 'confirmed',
  };
}

function harness(
  policy = { topIndividualResults: 10, topTeamResults: 0 },
  options: {
    teamFormat?: 'MIXED_PAIR';
    teamVerification?: ITeamResultVerificationReadiness;
    signing?: IOfficialSigningPolicy;
    repository?: IResultVerificationRepository;
  } = {},
) {
  let results = [
    rankedResult({
      id: RESULT_ONE_ID,
      participantId: 'participant-1',
      rank: 1,
      revision: 'a'.repeat(64),
      decisionCount: 1,
    }),
    rankedResult({
      id: RESULT_TWO_ID,
      participantId: 'participant-2',
      rank: 2,
      revision: 'b'.repeat(64),
    }),
  ];
  const checks: ResultVerificationCheck[] = [];
  const approvals: ResultListApprovalEntry[] = [];
  const repository: IResultVerificationRepository = {
    appendCheck: vi.fn((check) => checks.push(check)),
    findChecksByEvent: vi.fn(() => [...checks]),
    appendApprovalEntry: vi.fn((entry) => approvals.push(entry)),
    findApprovalEntryById: vi.fn((id) => approvals.find((entry) => entry.id === id) ?? null),
    findApprovalEntriesByEvent: vi.fn(() => [...approvals]),
  };
  const reader = {
    getProjectionsByEvent: vi.fn(() =>
      results.map((result) => ({
        result,
        display: {
          resultId: result.id,
          participantId: result.participantId,
          familyName: null,
          seriesScores: [],
          status: result.status,
          rankingShots: [],
          shots: [],
        },
      })),
    ),
  };
  const events = eventsOf({
    config: { name: 'Qualification' },
    resultVerification: policy,
    teamFormat: options.teamFormat,
  } as unknown as CompetitionTypeDefinition);
  const service = new ResultVerificationService(
    options.repository ?? repository,
    new ResultVerificationSourceRegistry([
      new QualificationResultVerificationSource(
        events,
        reader,
        options.teamVerification ?? new UnsupportedTeamResultVerificationReadiness(),
      ),
    ]),
    options.signing ?? manualSigning(),
  );
  return {
    service,
    checks,
    approvals,
    setResults: (next: RankedResultDto[]) => {
      results = next;
    },
    getResults: () => results,
  };
}

describe('ResultVerificationService', () => {
  it('honors the newest comparison and approval history when the recorder clock moves back', async () => {
    const db = migratedDatabase();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const repository = new SqliteResultVerificationRepository(db);
      const { service, getResults } = harness({ topIndividualResults: 1, topTeamResults: 0 }, { repository });
      const result = getResults()[0]!;
      const comparison = {
        eventId: EVENT_ID,
        resultScope: 'QUALIFICATION' as const,
        resultId: result.id,
        resultRevision: result.revision,
        evidenceSource: 'INDEPENDENT_MEMORY' as const,
        evidenceReference: 'Independent copy',
        manualInterventionsReviewed: true,
        officialName: 'RTS Jury A',
      };
      vi.setSystemTime(new Date('2026-08-28T10:00:05Z'));
      const first = await service.addCheck({ ...comparison, comparisonStatus: 'MATCHED' });
      expect(service.getStatus(EVENT_ID).readyForApproval).toBe(true);
      vi.setSystemTime(new Date('2026-08-28T10:00:04Z'));
      const mismatch = await service.addCheck({
        ...comparison,
        expectedPreviousCheckId: first.id,
        comparisonStatus: 'MISMATCH',
        note: 'Different from the original',
      });
      const status = service.getStatus(EVENT_ID);
      expect(status.results[0]?.latestCheck?.id).toBe(mismatch.id);
      expect(status.results[0]?.currentCheck?.id).toBe(mismatch.id);
      expect(status.readyForApproval).toBe(false);
      const approve = () =>
        service.approve({
          eventId: EVENT_ID,
          resultScope: 'QUALIFICATION',
          snapshotRevision: status.snapshotRevision,
          statement: 'Verified',
          officialName: 'RTS Jury B',
        });
      await expect(approve()).rejects.toThrow('not ready');
      await expect(
        service.addCheck({ ...comparison, expectedPreviousCheckId: first.id, comparisonStatus: 'MATCHED' }),
      ).rejects.toThrow('record changed');

      vi.setSystemTime(new Date('2026-08-28T10:00:03Z'));
      const corrected = await service.addCheck({
        ...comparison,
        expectedPreviousCheckId: mismatch.id,
        comparisonStatus: 'MATCHED',
      });
      const approval = await approve();
      expect(approval.checkIds).toEqual([corrected.id]);
      vi.setSystemTime(new Date('2026-08-28T10:00:02Z'));
      const revocation = await service.revokeApproval({
        approvalId: approval.id,
        reason: 'Recheck required',
        officialName: 'RTS Jury Chair',
      });
      const reloaded = service.getStatus(EVENT_ID);
      expect(reloaded.currentApproval).toBeNull();
      expect(reloaded.approvalHistory.map((entry) => entry.id)).toEqual([approval.id, revocation.id]);
    } finally {
      vi.useRealTimers();
      db.close();
    }
  });
  it('requires the RTS role for personal approvals and preserves separate revocation provenance', async () => {
    let actor: SigningActor = { id: TEAM_RUN_ID, name: 'Current RTS official', roles: ['JURY_MEMBER'] };
    const signing = new OfficialSigningPolicy({
      currentActor: () => actor,
      authenticationRequired: () => true,
      findActiveAccount: () => actor,
    });
    const { service, approvals, getResults } = harness({ topIndividualResults: 1, topTeamResults: 0 }, { signing });
    await service.addCheck({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      resultId: RESULT_ONE_ID,
      resultRevision: getResults()[0]!.revision,
      evidenceSource: 'INDEPENDENT_MEMORY',
      evidenceReference: 'Memory 12',
      comparisonStatus: 'MATCHED',
      manualInterventionsReviewed: true,
      officialName: 'Check official',
    });
    const status = await service.getStatus(EVENT_ID);
    const request = {
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION' as const,
      snapshotRevision: status.snapshotRevision,
      statement: 'Results verified',
      officialName: 'Supplied name',
    };
    await expect(service.approve(request)).rejects.toThrow('required official role');
    expect(approvals).toHaveLength(0);
    actor = { ...actor, roles: ['RTS_JURY'] };
    const approval = await service.approve(request);
    expect(approval).toMatchObject({
      officialName: actor.name,
      signingEvidence: { method: 'AUTHENTICATED', actorId: actor.id, recordedBy: actor.name },
    });

    actor = { ...actor, roles: [] };
    const revoke = { approvalId: approval.id, reason: 'Correction needed', officialName: 'External RTS official' };
    await expect(service.revokeApproval(revoke)).rejects.toThrow('required official role');
    await expect(service.revokeApproval({ ...revoke, method: 'EXTERNAL' })).rejects.toThrow('evidence');
    expect(approvals).toHaveLength(1);
    const revocation = await service.revokeApproval({
      ...revoke,
      method: 'EXTERNAL',
      recordedBy: 'Forged recorder',
      evidenceReference: 'Signed RTS form 42',
    });
    expect(revocation).toMatchObject({
      officialName: 'External RTS official',
      signingEvidence: {
        method: 'EXTERNAL',
        actorId: actor.id,
        recordedBy: actor.name,
        evidenceReference: 'Signed RTS form 42',
      },
    });
    const revoked = await service.getStatus(EVENT_ID);
    expect(revoked.currentApproval).toBeNull();
    expect(revoked.approvalHistory).toHaveLength(2);
    expect(revoked.approvalHistory.find((entry) => entry.id === approval.id)?.signingEvidence?.method).toBe(
      'AUTHENTICATED',
    );
  });

  it('blocks approval and publication for unresolved ranks outside the backup-check cutoff', async () => {
    const { service, getResults, setResults } = harness({ topIndividualResults: 1, topTeamResults: 0 });
    const first = getResults()[0]!;
    await service.addCheck({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      resultId: first.id,
      resultRevision: first.revision,
      evidenceSource: 'INDEPENDENT_MEMORY',
      evidenceReference: 'External printout',
      comparisonStatus: 'MATCHED',
      manualInterventionsReviewed: true,
      officialName: 'RTS Jury',
    });
    const before = await service.getStatus(EVENT_ID);
    await service.approve({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      snapshotRevision: before.snapshotRevision,
      statement: 'Verified',
      officialName: 'RTS Jury',
    });
    setResults(
      getResults().map((result, index) =>
        index === 1 ? { ...result, projectionIssues: ['Qualification tie needs inner-ten evidence'] } : result,
      ),
    );
    const after = await service.getStatus(EVENT_ID);
    expect(after.requiredIndividualChecks).toBe(1);
    expect(after.readyForApproval).toBe(false);
    expect(after.issues).toContain('Athlete 2: Qualification tie needs inner-ten evidence');
    await expect(
      service.approve({
        eventId: EVENT_ID,
        resultScope: 'QUALIFICATION',
        snapshotRevision: after.snapshotRevision,
        statement: 'Verified',
        officialName: 'RTS Jury',
      }),
    ).rejects.toThrow('not ready');
    const publication = new VerifiedResultPublicationReadiness(service, () => null).read(
      EVENT_ID,
      'QUALIFICATION',
    ).readiness;
    expect(publication.supported).toBe(true);
    expect(publication.verificationIssues).toContain('Athlete 2: Qualification tie needs inner-ten evidence');
  });

  it('requires current matched top-result checks before appending an RTS Jury approval', async () => {
    const { service, checks, approvals, getResults } = harness();

    const initial = await service.getStatus(EVENT_ID);
    expect(initial).toMatchObject({
      requiredIndividualChecks: 2,
      checkedIndividualResults: 0,
      readyForApproval: false,
    });

    for (const result of getResults()) {
      await service.addCheck({
        eventId: EVENT_ID,
        resultScope: 'QUALIFICATION',
        resultId: result.id,
        resultRevision: result.revision,
        evidenceSource: 'INDEPENDENT_MEMORY',
        evidenceReference: `Memory ${result.rank}`,
        comparisonStatus: 'MATCHED',
        manualInterventionsReviewed: result.decisionCount > 0,
        officialName: 'RTS Jury A',
      });
    }

    const checked = await service.getStatus(EVENT_ID);
    expect(checks).toHaveLength(2);
    expect(checked).toMatchObject({ checkedIndividualResults: 2, readyForApproval: true });

    const approval = await service.approve({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      snapshotRevision: checked.snapshotRevision,
      statement: 'Official Final Results verified',
      officialName: 'RTS Jury B',
    });

    expect(approval).toMatchObject({ type: 'APPROVAL', active: true, current: true });
    expect(approval.checkIds).toEqual(checks.map((check) => check.id));
    expect(approvals).toHaveLength(1);
    expect((await service.getStatus(EVENT_ID)).currentApproval?.id).toBe(approval.id);
  });

  it('marks checks and an approval stale without deleting their history when a result changes', async () => {
    const { service, setResults, getResults } = harness();
    const first = getResults()[0]!;
    await service.addCheck({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      resultId: first.id,
      resultRevision: first.revision,
      evidenceSource: 'TARGET_PRINTOUT',
      evidenceReference: 'Printout 1',
      comparisonStatus: 'MATCHED',
      manualInterventionsReviewed: true,
      officialName: 'RTS Jury A',
    });
    const second = getResults()[1]!;
    await service.addCheck({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      resultId: second.id,
      resultRevision: second.revision,
      evidenceSource: 'TARGET_PRINTOUT',
      evidenceReference: 'Printout 2',
      comparisonStatus: 'MATCHED',
      manualInterventionsReviewed: false,
      officialName: 'RTS Jury A',
    });
    const ready = await service.getStatus(EVENT_ID);
    await service.approve({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      snapshotRevision: ready.snapshotRevision,
      statement: 'Verified',
      officialName: 'RTS Jury B',
    });

    setResults([{ ...first, revision: 'c'.repeat(64), totalScore: 99.9 }, second]);
    const changed = await service.getStatus(EVENT_ID);

    expect(changed.currentApproval).toBeNull();
    expect(changed.approvalHistory).toHaveLength(1);
    expect(changed.approvalHistory[0]).toMatchObject({ active: true, current: false });
    expect(changed.results[0]?.latestCheck).toMatchObject({ current: false });
    expect(changed.results[0]?.currentCheck).toBeNull();
    expect(changed.readyForApproval).toBe(false);
  });

  it('records and revokes approval through linked append-only entries', async () => {
    const { service, getResults, approvals } = harness();
    for (const result of getResults()) {
      await service.addCheck({
        eventId: EVENT_ID,
        resultScope: 'QUALIFICATION',
        resultId: result.id,
        resultRevision: result.revision,
        evidenceSource: 'TARGET_PRINTOUT',
        evidenceReference: 'Controlled printout',
        comparisonStatus: 'MATCHED',
        manualInterventionsReviewed: true,
        officialName: 'RTS Jury A',
      });
    }
    const status = await service.getStatus(EVENT_ID);
    const approval = await service.approve({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      snapshotRevision: status.snapshotRevision,
      statement: 'Verified',
      officialName: 'RTS Jury B',
    });

    const revocation = await service.revokeApproval({
      approvalId: approval.id,
      reason: 'Approval entered by the wrong official',
      officialName: 'RTS Jury Chair',
    });

    expect(revocation).toMatchObject({ type: 'REVOCATION', reversesApprovalId: approval.id, active: false });
    expect(approvals).toHaveLength(2);
    expect((await service.getStatus(EVENT_ID)).currentApproval).toBeNull();
  });

  it('blocks sign-off when a competition policy requires unsupported team verification', async () => {
    const { service } = harness({ topIndividualResults: 0, topTeamResults: 3 });

    const status = await service.getStatus(EVENT_ID);

    expect(status).toMatchObject({
      requiredIndividualChecks: 0,
      requiredTeamChecks: 3,
      teamVerificationSupported: false,
      readyForApproval: false,
    });
    expect(status.issues).toContain('Verification of the top 3 team results is not implemented');
    await expect(
      service.approve({
        eventId: EVENT_ID,
        resultScope: 'QUALIFICATION',
        snapshotRevision: status.snapshotRevision,
        statement: 'Verified',
        officialName: 'RTS Jury A',
      }),
    ).rejects.toThrow('Result list is not ready');
  });

  it('retains OTHER evidence without treating it as an ISSF 6.14.8 qualifying comparison', async () => {
    const { service, getResults } = harness({ topIndividualResults: 1, topTeamResults: 0 });
    const result = getResults()[0]!;

    const check = await service.addCheck({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      resultId: result.id,
      resultRevision: result.revision,
      evidenceSource: 'OTHER',
      evidenceReference: 'Non-EST controlled export',
      comparisonStatus: 'MATCHED',
      manualInterventionsReviewed: true,
      officialName: 'RTS Jury A',
    });

    expect(check.qualifies).toBe(false);
    expect((await service.getStatus(EVENT_ID)).readyForApproval).toBe(false);
  });

  it('accepts a current independent team-memory run through the readiness port', async () => {
    const teamVerification: ITeamResultVerificationReadiness = {
      assess: vi.fn(() => ({
        supported: true,
        configuredChecks: 3,
        requiredChecks: 2,
        checkedResults: 2,
        snapshotRevision: 'd'.repeat(64),
        currentVerificationId: TEAM_RUN_ID,
        issues: [],
      })),
    };
    const { service } = harness(
      { topIndividualResults: 0, topTeamResults: 3 },
      { teamFormat: 'MIXED_PAIR', teamVerification },
    );

    const status = await service.getStatus(EVENT_ID);

    expect(teamVerification.assess).toHaveBeenCalledWith(
      {
        eventId: EVENT_ID,
        resultKind: 'MIXED_TEAM',
        configuredChecks: 3,
        requireResults: true,
        competingResultIds: [RESULT_ONE_ID, RESULT_TWO_ID],
      },
      [
        expect.objectContaining({ result: expect.objectContaining({ id: RESULT_ONE_ID }) }),
        expect.objectContaining({ result: expect.objectContaining({ id: RESULT_TWO_ID }) }),
      ],
    );
    expect(status).toMatchObject({
      configuredTeamChecks: 3,
      requiredTeamChecks: 2,
      checkedTeamResults: 2,
      teamVerificationRunId: TEAM_RUN_ID,
      readyForApproval: true,
    });

    const approval = await service.approve({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      snapshotRevision: status.snapshotRevision,
      statement: 'Team results verified',
      officialName: 'RTS Jury A',
    });
    expect(approval.checkIds).toEqual([TEAM_RUN_ID]);
  });

  it('marks approval stale when the official team-result snapshot changes', async () => {
    let revision = 'd'.repeat(64);
    let currentVerificationId: string | null = TEAM_RUN_ID;
    const teamVerification: ITeamResultVerificationReadiness = {
      assess: vi.fn(() => ({
        supported: true,
        configuredChecks: 3,
        requiredChecks: 2,
        checkedResults: currentVerificationId ? 2 : 0,
        snapshotRevision: revision,
        currentVerificationId,
        issues: currentVerificationId
          ? []
          : ['Required team results need a current EST printout or independent-memory comparison'],
      })),
    };
    const { service } = harness({ topIndividualResults: 0, topTeamResults: 3 }, { teamVerification });
    const ready = await service.getStatus(EVENT_ID);
    await service.approve({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      snapshotRevision: ready.snapshotRevision,
      statement: 'Team results verified',
      officialName: 'RTS Jury A',
    });

    revision = 'e'.repeat(64);
    currentVerificationId = null;
    const changed = await service.getStatus(EVENT_ID);

    expect(changed.currentApproval).toBeNull();
    expect(changed.approvalHistory[0]).toMatchObject({ active: true, current: false });
    expect(changed.readyForApproval).toBe(false);
  });
});
