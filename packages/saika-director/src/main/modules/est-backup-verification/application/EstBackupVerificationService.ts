import type { IParticipantRepository } from '@/main/modules/championship';
import { backupRecordsDigest, type IEstBackupSourceReader } from '@/main/modules/est-backup-sources';
import {
  rankedVerificationResults,
  type ITeamResultVerificationReadiness,
  type TeamResultVerificationKind,
  type TeamResultVerificationReadiness,
  type TeamResultVerificationReadinessRequest,
} from '@/main/modules/result-verification';
import type { IQualificationResultsReader, QualificationResultProjection } from '@/main/modules/results';
import type {
  CreateEstBackupVerificationPayload,
  EstBackupVerificationRunDto,
  TeamResultDto,
  TeamResultFormatDto,
} from '@/shared/ipc/contracts';

import { compareEstBackup, type OfficialBackupSubject } from '../domain/EstBackupComparator';
import type { IEstBackupVerificationRepository } from '../domain/IEstBackupVerificationRepository';

import type { IEstBackupSubjectSource } from './IEstBackupSubjectSource';
import { sha256Json } from '@/main/domain/sha256Json';

const ISSF_TEAM_RESULTS_TO_VERIFY = 3;

export interface TeamQualificationResultsReader {
  getQualification(
    eventId: string,
    format: TeamResultFormatDto,
    verified?: readonly QualificationResultProjection[],
  ): TeamResultDto[];
}

export class EstBackupVerificationService implements ITeamResultVerificationReadiness {
  constructor(
    private readonly repository: IEstBackupVerificationRepository,
    private readonly participants: Pick<IParticipantRepository, 'findByEventId'>,
    private readonly qualificationResults: IQualificationResultsReader,
    private readonly teamResults: TeamQualificationResultsReader,
    private readonly finalSubjects: IEstBackupSubjectSource,
    private readonly sources: IEstBackupSourceReader,
    private readonly individualCheckCount: (eventId: string) => number,
  ) {}

  async list(eventId: string): Promise<EstBackupVerificationRunDto[]> {
    return this.repository.findByEvent(eventId);
  }

  async verify(input: CreateEstBackupVerificationPayload): Promise<EstBackupVerificationRunDto> {
    if (input.sourceId) {
      const source = this.sources.get(input.sourceId);
      if (
        source.eventId !== input.eventId ||
        source.recordsSha256 !== backupRecordsDigest(input.records) ||
        source.sourceReference !== input.sourceReference
      )
        throw new Error(
          'The comparison no longer matches its retained source; reload the source or use manual records',
        );
    }
    const scope = input.resultScope ?? 'QUALIFICATION';
    const official =
      scope === 'FINAL'
        ? await this.finalSubjects.load(input)
        : input.resultKind === 'INDIVIDUAL'
          ? this.individualSubjects(input.eventId, input.keyType)
          : this.teamSubjects(input.eventId, input.resultKind, input.keyType);
    const items = compareEstBackup(official, input.records, input.detailRequirement);
    const interventionsPresent = official.some((subject) => subject.interventionCount > 0);
    const interventionReviewStatement = input.interventionReviewStatement?.trim() || null;
    const comparedOfficialItems = items.filter((item) => item.officialRank !== null);
    const run: EstBackupVerificationRunDto = {
      id: input.id ?? crypto.randomUUID(),
      ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      eventId: input.eventId,
      resultScope: scope,
      resultKind: input.resultKind,
      keyType: input.keyType,
      sourceName: input.sourceName.trim(),
      sourceReference: input.sourceReference?.trim() || null,
      items,
      snapshotRevision: calculateSubjectRevision(official),
      interventionReviewStatement,
      verified:
        official.length > 0 &&
        comparedOfficialItems.length === official.length &&
        comparedOfficialItems.every((item) => item.status === 'MATCH') &&
        (!interventionsPresent || interventionReviewStatement !== null),
      officialName: input.officialName.trim(),
      verifiedAt: input.verifiedAt ?? new Date().toISOString(),
    };
    this.repository.append(run, input.records);
    return run;
  }

  assess(
    request: TeamResultVerificationReadinessRequest,
    qualification?: readonly QualificationResultProjection[],
  ): TeamResultVerificationReadiness {
    if (!Number.isInteger(request.configuredChecks) || request.configuredChecks < 0) {
      throw new Error('configuredChecks must be a non-negative integer');
    }
    if (request.configuredChecks === 0 && !request.requireResults) {
      return {
        supported: true,
        configuredChecks: 0,
        requiredChecks: 0,
        checkedResults: 0,
        snapshotRevision: null,
        currentVerificationId: null,
        issues: [],
      };
    }

    const snapshot = this.teamSnapshot(request.eventId, request.resultKind, qualification);
    const requiredTeams = snapshot.teams.slice(0, request.configuredChecks);
    const requiredChecks = requiredTeams.length;
    const comparisonRevision = snapshot.subjects.length > 0 ? calculateSubjectRevision(snapshot.subjects) : null;
    const unresolved = request.requireResults ? snapshot.unresolvedDeclarations : [];
    const unassigned = (request.competingResultIds ?? []).filter((id) => !snapshot.declaredResultIds.has(id)).sort();
    const snapshotRevision =
      unresolved.length || unassigned.length
        ? sha256Json({ comparisonRevision, unresolved, unassigned })
        : comparisonRevision;
    const issues = [
      ...unresolved.map((team) => `Mixed Team ${team.teamId} requires entry review: ${team.issues.join('; ')}`),
      ...unassigned.map((id) => `Competing result ${id} has no declared Mixed Team`),
    ];
    const supported = request.configuredChecks <= ISSF_TEAM_RESULTS_TO_VERIFY;

    if (!supported) {
      issues.push(
        `The EST backup adapter supports at most ${ISSF_TEAM_RESULTS_TO_VERIFY} team results; ${request.configuredChecks} are configured`,
      );
    }
    if (request.requireResults && snapshot.teams.length === 0) {
      issues.push(`No eligible ${teamResultLabel(request.resultKind)} results are available for verification`);
    }
    if (requiredTeams.some((team) => team.unresolvedTie)) {
      issues.push('A required team result has an unresolved ranking tie');
    }
    if (requiredTeams.some((team) => team.issues.length > 0)) {
      issues.push('A required team result has unresolved projection issues');
    }

    const latestCurrentRun =
      comparisonRevision === null
        ? null
        : (this.repository
            .findByEvent(request.eventId)
            .filter(
              (run) =>
                (run.resultScope ?? 'QUALIFICATION') === 'QUALIFICATION' &&
                run.resultKind === request.resultKind &&
                run.snapshotRevision === comparisonRevision,
            )
            .at(-1) ?? null);
    const checkedResults = latestCurrentRun?.verified
      ? Math.min(
          requiredChecks,
          latestCurrentRun.items.filter((item) => item.officialRank !== null && item.status === 'MATCH').length,
        )
      : 0;

    if (requiredChecks > 0 && !latestCurrentRun) {
      issues.push('Required team results need a current EST printout or independent-memory comparison');
    } else if (requiredChecks > 0 && !latestCurrentRun?.verified) {
      issues.push(
        'The latest EST printout or independent-memory comparison for the current team results is not verified',
      );
    }

    return {
      supported,
      configuredChecks: request.configuredChecks,
      requiredChecks,
      checkedResults,
      snapshotRevision,
      currentVerificationId: latestCurrentRun?.verified ? latestCurrentRun.id : null,
      issues,
    };
  }

  private individualSubjects(
    eventId: string,
    keyType: CreateEstBackupVerificationPayload['keyType'],
  ): OfficialBackupSubject[] {
    if (keyType === 'TEAM_ID') throw new Error('Individual backup verification cannot use TEAM_ID');
    const participants = new Map(this.participants.findByEventId(eventId).map((item) => [item.id.value, item]));
    return rankedVerificationResults(
      this.qualificationResults.getByEvent(eventId),
      this.individualCheckCount(eventId),
    ).map((result) => {
      const participant = participants.get(result.participantId);
      if (!participant) throw new Error(`Participant ${result.participantId} was not found`);
      const key =
        keyType === 'PARTICIPANT_ID'
          ? participant.id.value
          : keyType === 'START_NUMBER'
            ? participant.officialEntry.startNumber
            : participant.officialEntry.issfId;
      if (!key) throw new Error(`${result.playerName} has no ${keyType} for backup comparison`);
      return {
        resultBinding: { resultId: result.id, participantId: result.participantId, resultRevision: result.revision },
        key,
        name: result.playerName,
        rank: result.rank,
        totalScore: result.totalScore,
        seriesScores: result.seriesScores,
        ...(result.shotScores ? { shotScores: result.shotScores } : {}),
        interventionCount: result.decisionCount,
      };
    });
  }

  private teamSubjects(
    eventId: string,
    resultKind: 'TEAM' | 'MIXED_TEAM',
    keyType: CreateEstBackupVerificationPayload['keyType'],
  ): OfficialBackupSubject[] {
    if (keyType !== 'TEAM_ID') throw new Error('Team backup verification must use TEAM_ID');
    return this.teamSnapshot(eventId, resultKind).subjects;
  }

  private teamSnapshot(
    eventId: string,
    resultKind: TeamResultVerificationKind,
    qualification?: readonly QualificationResultProjection[],
  ) {
    const allTeams = this.teamResults.getQualification(
      eventId,
      resultKind === 'MIXED_TEAM' ? 'MIXED_PAIR' : 'THREE_MEMBER',
      qualification,
    );
    const unresolvedDeclarations =
      resultKind !== 'MIXED_TEAM'
        ? []
        : allTeams
            .filter(
              (team) =>
                !team.eligible &&
                team.members.some((m) => m.sourceResult || m.withheldResult) &&
                team.members.some((member) => member.entryStatus === 'COMPETING') &&
                team.members.every((member) => member.classificationCode === null),
            )
            .map((team) => ({
              teamId: team.teamId,
              revision: team.composition?.revision ?? null,
              issues: team.issues,
              entries: team.members
                .map((m) => ({ id: m.participantId, result: m.sourceResult ?? m.withheldResult ?? null }))
                .sort((a, b) => a.id.localeCompare(b.id)),
            }))
            .sort((a, b) => a.teamId.localeCompare(b.teamId));
    const teams = allTeams
      .filter(
        (team): team is TeamResultDto & { totalScore: number } =>
          team.eligible && team.rank > 0 && team.totalScore !== null,
      )
      .sort((left, right) => left.rank - right.rank)
      .slice(0, ISSF_TEAM_RESULTS_TO_VERIFY);
    return {
      teams,
      unresolvedDeclarations,
      declaredResultIds: new Set(
        allTeams.flatMap((team) =>
          team.members.flatMap((member) => {
            const result = member.sourceResult ?? member.withheldResult;
            return result ? [result.id] : [];
          }),
        ),
      ),
      subjects: teams.map((team) => ({
        key: team.teamId,
        ...(team.composition && { teamCompositionRevision: team.composition.revision }),
        memberResultBindings: team.members
          .flatMap(({ participantId, sourceResult }) =>
            sourceResult ? [{ participantId, resultId: sourceResult.id, resultRevision: sourceResult.revision }] : [],
          )
          .sort((left, right) => left.participantId.localeCompare(right.participantId)),
        name: team.teamName,
        rank: team.rank,
        totalScore: team.totalScore,
        seriesScores: team.tieEvidence.seriesTotals,
        interventionCount: team.members.reduce((sum, member) => sum + member.decisionCount, 0),
      })),
    };
  }
}

function calculateSubjectRevision(subjects: readonly OfficialBackupSubject[]): string {
  return sha256Json(subjects);
}

function teamResultLabel(kind: TeamResultVerificationKind): string {
  return kind === 'MIXED_TEAM' ? 'Mixed Team' : 'three-member Team';
}
