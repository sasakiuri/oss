import type { IEventDefinitionReader } from '@/main/modules/championship';
import type { QualificationResultsReader } from '@/main/modules/results';
import { resultKindOf } from '@/shared/competitionTypes';

import type {
  ITeamResultVerificationReadiness,
  TeamResultVerificationKind,
} from '../application/ITeamResultVerificationReadiness';
import type {
  IResultVerificationSource,
  ResultVerificationSourceSnapshot,
} from '../application/ResultVerificationSource';

/** Qualification projection, team-memory checks and event policy adapter. */
export class QualificationResultVerificationSource implements IResultVerificationSource {
  readonly resultScope = 'QUALIFICATION' as const;

  constructor(
    private readonly events: Pick<IEventDefinitionReader, 'get'>,
    private readonly results: Pick<QualificationResultsReader, 'getProjectionsByEvent'>,
    private readonly teamVerification: ITeamResultVerificationReadiness,
  ) {}

  load(eventId: string): ResultVerificationSourceSnapshot {
    const definition = this.events.get(eventId);
    const policy = definition.resultVerification ?? { topIndividualResults: 0, topTeamResults: 0 };
    const qualification = this.results.getProjectionsByEvent(eventId);
    const results = qualification.map((item) => item.result);
    const mixedTeam = resultKindOf(definition).unit === 'MIXED_TEAM';
    const teamResultKind: TeamResultVerificationKind = mixedTeam ? 'MIXED_TEAM' : 'TEAM';
    const teamReadiness = this.teamVerification.assess(
      {
        eventId,
        resultKind: teamResultKind,
        configuredChecks: policy.topTeamResults,
        requireResults: mixedTeam,
        ...(mixedTeam && {
          competingResultIds: results
            .filter((result) => result.entryStatus === 'COMPETING' && result.classificationCode === null)
            .map((result) => result.id),
        }),
      },
      qualification,
    );

    return {
      eventId,
      resultScope: this.resultScope,
      projections: { qualification, display: qualification.map((item) => item.display) },
      configuredIndividualChecks: policy.topIndividualResults,
      configuredTeamChecks: policy.topTeamResults,
      teamVerificationSupported: teamReadiness.supported,
      requiredTeamChecks: teamReadiness.requiredChecks,
      checkedTeamResults: teamReadiness.checkedResults,
      teamVerificationRunId: teamReadiness.currentVerificationId,
      teamSnapshotRevision: teamReadiness.snapshotRevision,
      sourceRevision: null,
      results: results.map((result) => ({
        resultId: result.id,
        participantId: result.participantId,
        subjectKind: 'INDIVIDUAL',
        subjectId: result.participantId,
        revision: result.revision,
        rank: result.rank,
        entryStatus: result.entryStatus,
        playerName: result.playerName,
        affiliation: result.affiliation,
        relayNumber: result.relayNumber,
        totalScore: result.totalScore,
        classificationCode: result.classificationCode,
        decisionCount: result.decisionCount,
        projectionIssues: result.projectionIssues,
        status: result.status,
        evidenceSummary: result.evidenceSummary,
      })),
      issues: [
        ...teamReadiness.issues,
        ...results.flatMap((result) => result.projectionIssues.map((issue) => `${result.playerName}: ${issue}`)),
      ],
    };
  }
}
