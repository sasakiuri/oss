// SPDX-License-Identifier: MIT
import type { IShotObservationEvidenceJournal } from '@/main/modules/mqtt';
import { archivedOriginalConflicts, type ObservationReviewService } from '@/main/modules/observation-reviews';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import {
  EventId,
  GetFiringPointAssignmentsByRelayToken,
  ParticipantId,
  type IEventDefinitionReader,
  type RelayFiringPointAssignment,
} from '@/main/modules/championship';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';
import type { CompetitionShotPayload } from '@sasakiuri/saika-protocol/Shots';
import type { CompetitionShotObservation, ICompetitionShotJournal } from '@/main/modules/mqtt';

import type { IResultRepository, SubmittedResultSession } from '../../domain/IResultRepository';
import { Result } from '../../domain/Result';
import { ResultId } from '../../domain/ResultId';
import { layoutQualificationScoreSeries } from '../../domain/QualificationScoreLayout';
import type { PublishMqttResultsCommand, PublishResultsResponse } from './PublishMqttResults';
import { expectedScoreMode } from './laneScoreSnapshot';
import { assembleRankingEvidence, type RankingShotSourceEvidence } from '../../domain/RankingEvidenceAssembler';

function scoreFromX10(value: number): number {
  return value / 10;
}

function journalEvidence(observation: CompetitionShotObservation): RankingShotSourceEvidence {
  return {
    shotId: observation.shotId,
    stageIndex: observation.stageIndex,
    seriesIndex: observation.seriesIndex,
    shotNumberInSeries: observation.shotNumberInSeries,
    effectiveScoreX10: observation.effectiveScoreX10,
    deviceScoreX10: observation.deviceScoreX10,
    calculatedScoreX10: observation.calculatedScoreX10,
    calculatedScoreAvailable: observation.calculatedScoreAvailable,
    innerTen: observation.innerTen,
  };
}

function payloadEvidence(shot: CompetitionShotPayload): RankingShotSourceEvidence {
  return {
    shotId: shot.shotId,
    stageIndex: shot.stageIndex,
    seriesIndex: shot.seriesIndex,
    shotNumberInSeries: shot.shotNumberInSeries,
    effectiveScoreX10: shot.effectiveScoreX10 ?? shot.rawScoreX10,
    deviceScoreX10: shot.deviceScoreX10 ?? null,
    calculatedScoreX10: shot.calculatedScoreX10 ?? shot.rawScoreX10,
    calculatedScoreAvailable: shot.calculatedScoreX10 !== undefined,
    innerTen: shot.innerTen,
  };
}

function sameNumbers(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function hasSameResultData(existing: Result, candidate: Result): boolean {
  return (
    existing.eventId.value === candidate.eventId.value &&
    existing.participantId.value === candidate.participantId.value &&
    existing.playerName === candidate.playerName &&
    existing.affiliation === candidate.affiliation &&
    existing.totalScore === candidate.totalScore &&
    existing.relayNumber === candidate.relayNumber &&
    sameNumbers(existing.seriesScores, candidate.seriesScores) &&
    sameNumbers(existing.shots, candidate.shots)
  );
}

/** A failure to read or assess the archived originals a filing is checked against. */
class ArchivedSourceError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

export class PublishMqttResultsHandler {
  constructor(
    private readonly queryBus: QueryBus,
    private readonly events: Pick<IEventDefinitionReader, 'find'>,
    private readonly resultRepository: IResultRepository,
    private readonly shotJournal: Pick<ICompetitionShotJournal, 'findByCompetition'>,
    private readonly reviews: Pick<ObservationReviewService, 'assess'>,
    private readonly evidence: Pick<IShotObservationEvidenceJournal, 'findPending'>,
  ) {}

  async execute(command: PublishMqttResultsCommand): Promise<PublishResultsResponse> {
    const definition = this.events.find(command.eventId);
    if (!definition) {
      return { savedCount: 0, errors: [`Event ${command.eventId} not found`] };
    }
    if (definition.id !== command.competitionTypeId) {
      return {
        savedCount: 0,
        errors: [
          `Event ${command.eventId} uses competition type ${definition.id}, but competition ${command.competitionId} uses ${command.competitionTypeId}`,
        ],
      };
    }
    if (command.lanes.length === 0) {
      return {
        savedCount: 0,
        errors: [`Competition ${command.competitionId} has no Lane result data`],
      };
    }

    const relayAssignments = await this.queryBus.execute(GetFiringPointAssignmentsByRelayToken, {
      eventId: command.eventId,
      relayNumber: command.relayNumber,
    });
    if (relayAssignments.length === 0) {
      return {
        savedCount: 0,
        errors: [`Event ${command.eventId} relay ${command.relayNumber} has no firing-point assignments`],
      };
    }
    const file = () => this.file(command, definition, relayAssignments);
    try {
      return this.resultRepository.transaction(file);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        savedCount: 0,
        errors: [error instanceof ArchivedSourceError ? `Cannot verify archived sources: ${message}` : message],
      };
    }
  }

  /** The archived shot journal, its original conflicts and their reviews, and the originals still undecoded. */
  private archivedSources(competitionId: string) {
    try {
      const journalObservations = this.shotJournal.findByCompetition(competitionId);
      const conflicts = archivedOriginalConflicts(journalObservations);
      const undecoded = this.evidence.findPending(competitionId);
      const resolved = new Set(
        (conflicts.length
          ? this.reviews.assess(
              competitionId,
              conflicts.map((c) => c.subject),
            )
          : []
        )
          .filter((c) => c.resolved)
          .map((c) => c.subject.id),
      );
      return { journalObservations, conflicts, undecoded, resolved };
    } catch (error) {
      throw new ArchivedSourceError(error);
    }
  }

  private file(
    command: PublishMqttResultsCommand,
    definition: CompetitionTypeDefinition,
    relayAssignments: RelayFiringPointAssignment[],
  ): PublishResultsResponse {
    const relayAssignmentsByParticipantId = new Map(
      relayAssignments.map((assignment) => [assignment.participantId, assignment]),
    );

    const expectedAcc = expectedScoreMode(definition);
    const errors: string[] = [];
    const results: Result[] = [];
    const laneIdByParticipantId = new Map<string, string>();
    const submittedSessions = new Map<string, SubmittedResultSession>();
    const existingCompetitionResults = this.resultRepository.findByCompetitionId(
      command.eventId,
      command.relayNumber,
      command.competitionId,
    );
    const { journalObservations, conflicts, undecoded, resolved } = this.archivedSources(command.competitionId);
    const holds: string[] = [];
    for (const lane of command.lanes) {
      const athlete = lane.assignment?.competitionId === command.competitionId ? lane.assignment.athlete : null;
      const score = lane.score?.competitionId === command.competitionId ? lane.score : null;
      if (!athlete) {
        errors.push(`Lane ${lane.laneId} has no tournament athlete assigned`);
        continue;
      }
      if (!score) {
        errors.push(`Lane ${lane.laneId} has no score for competition ${command.competitionId}`);
        continue;
      }
      if (score.acc !== expectedAcc) {
        errors.push(
          `Lane ${lane.laneId} uses ${score.acc} scoring, but competition type ${definition.id} requires ${expectedAcc}`,
        );
        continue;
      }
      const relayAssignment = relayAssignmentsByParticipantId.get(athlete.id);
      if (!relayAssignment) {
        errors.push(
          `Participant ${athlete.id} on Lane ${lane.laneId} is not assigned to relay ${command.relayNumber} of event ${command.eventId}`,
        );
        continue;
      }
      const previousLaneId = laneIdByParticipantId.get(athlete.id);
      if (previousLaneId !== undefined) {
        errors.push(`Participant ${athlete.id} is assigned to multiple Lanes: ${previousLaneId} and ${lane.laneId}`);
        continue;
      }
      if (lane.assignment?.laneId !== lane.laneId || score.laneId !== lane.laneId) {
        errors.push(`Source Lane does not match the return for Lane ${lane.laneId}`);
        continue;
      }
      const source = score.sourceAssignment;
      if (
        source &&
        (source.participantId !== athlete.id ||
          (source.registeredSessionId === undefined
            ? !(Date.parse(source.assignedAt) < Date.parse(source.sessionStartedAt))
            : source.registeredSessionId !== score.sessionId) ||
          Date.parse(source.assignedAt) > Date.parse(score.publishedAt) ||
          Date.parse(source.sessionStartedAt) > Date.parse(score.publishedAt))
      ) {
        errors.push(`Original session ${score.sessionId} does not identify participant ${athlete.id} for this return`);
        continue;
      }
      laneIdByParticipantId.set(athlete.id, lane.laneId);
      submittedSessions.set(athlete.id, { id: score.sessionId, assignment: source });

      const disputed = conflicts.filter((c) => c.subject.laneId === lane.laneId && c.sessionIds.has(score.sessionId));
      const pending = [
        ...disputed.filter((c) => !resolved.has(c.subject.id)).map((c) => c.subject.id),
        ...undecoded
          .filter((r) => r.laneId === lane.laneId && (r.sessionId === null || r.sessionId === score.sessionId))
          .map((r) => r.id),
      ];
      if (pending.length) {
        for (const subjectId of pending)
          this.resultRepository.recordSourceHold(command.eventId, command.competitionId, athlete.id, subjectId);
        holds.push(`Participant ${athlete.id}: archived originals require review (${pending.join(', ')})`);
        submittedSessions.set(athlete.id, { id: score.sessionId, assignment: source, held: true });
        continue;
      }
      const excluded = new Set(disputed.flatMap((c) => [...c.shotIds]));
      try {
        const sources = [
          ...journalObservations
            .filter(
              (observation) =>
                !excluded.has(observation.shotId) &&
                observation.laneId === lane.laneId &&
                observation.sessionId === score.sessionId &&
                observation.mode === 'MATCH' &&
                observation.scored &&
                observation.isRecorded,
            )
            .map(journalEvidence),
          ...lane.shots
            .filter(
              (shot) =>
                !excluded.has(shot.shotId) &&
                shot.competitionId === command.competitionId &&
                shot.laneId === lane.laneId &&
                shot.sessionId === score.sessionId &&
                shot.mode === 'MATCH' &&
                shot.scored &&
                shot.isRecorded,
            )
            .map(payloadEvidence),
        ];
        const layout = layoutQualificationScoreSeries(
          definition,
          score.stages.flatMap((stage) =>
            stage.series.map((series) => ({
              stageIndex: stage.stageIndex,
              seriesIndex: series.seriesIndex,
              scoresX10: series.shots,
              totalX10: series.seriesTotalX10,
            })),
          ),
        );
        const rankingEvidence = assembleRankingEvidence(layout, sources);
        const candidate = Result.create({
          id: ResultId.generate(),
          eventId: EventId.create(command.eventId),
          participantId: ParticipantId.create(athlete.id),
          playerName: relayAssignment.playerName,
          affiliation: relayAssignment.affiliation,
          totalScore: scoreFromX10(score.totalScoreX10),
          seriesScores: layout.map((series) => scoreFromX10(series.totalX10)),
          shots: layout.flatMap((series) => series.scoresX10.map(scoreFromX10)),
          relayNumber: command.relayNumber,
          status: 'published',
          format: definition.resultFormat,
          sourceCompetitionId: command.competitionId,
          familyName: relayAssignment.familyName,
          sourceLaneId: lane.laneId,
          rankingShots: rankingEvidence,
        });
        const existingResult = this.resultRepository.findByParticipantId(athlete.id);
        if (
          existingResult &&
          (existingResult.eventId.value !== command.eventId || existingResult.relayNumber !== command.relayNumber)
        ) {
          errors.push(
            `Participant ${athlete.id} already has a result in event ${existingResult.eventId.value}, relay ${existingResult.relayNumber}`,
          );
          continue;
        }
        if (existingResult?.status === 'confirmed') {
          if (
            existingResult.sourceCompetitionId !== null &&
            existingResult.sourceCompetitionId !== command.competitionId
          ) {
            errors.push(
              `Participant ${athlete.id} has a confirmed result from competition ${existingResult.sourceCompetitionId}`,
            );
            continue;
          }
          if (!hasSameResultData(existingResult, candidate)) {
            errors.push(`Participant ${athlete.id} has a confirmed result that differs from the Lane result`);
            continue;
          }
          results.push(existingResult);
          continue;
        }
        results.push(candidate);
      } catch (error) {
        errors.push(
          `Failed to prepare result for lane ${lane.laneId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    for (const existingResult of existingCompetitionResults) {
      if (existingResult.status === 'confirmed' && !laneIdByParticipantId.has(existingResult.participantId.value)) {
        errors.push(
          `Confirmed result for participant ${existingResult.participantId.value} is missing from the Lane result data`,
        );
      }
    }

    if (errors.length > 0 || !results.length) {
      return { savedCount: 0, errors: [...errors, ...holds] };
    }

    try {
      this.resultRepository.replaceByCompetitionId(
        command.eventId,
        command.relayNumber,
        command.competitionId,
        results,
        submittedSessions,
      );
      return { savedCount: results.length, errors: holds };
    } catch (error) {
      return {
        savedCount: 0,
        errors: [`Failed to save results: ${error instanceof Error ? error.message : String(error)}`],
      };
    }
  }
}
