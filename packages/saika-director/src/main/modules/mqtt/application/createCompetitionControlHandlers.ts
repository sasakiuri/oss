// SPDX-License-Identifier: MIT
import { GetEventByIdToken } from '@/main/modules/championship';
import {
  PublishMqttFinalResultsToken,
  PublishMqttMixedTeamFinalResultsToken,
  PublishMqttResultsToken,
  type PublishResultsResponse,
} from '@/main/modules/results';
import { assertParticipantEligible } from '@/main/shared-infra/operations/ParticipantEligibility';
import type { mqttContract } from '@/shared/ipc/contracts';
import type { CompetitionDefinitionPreconditions } from './CompetitionDefinitionPreconditions';
import { roundTypeOf } from './CompetitionStateRegistry';
import type { DirectorMqttService } from './DirectorMqttService';
import type { CompetitionResultLane } from './DirectorMqttTypes';

import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { ICompetitionDataGuard } from '@/main/shared-infra/operations/CompetitionDataGuard';
import type { RuntimeOperationGate } from '@/main/shared-infra/operations/RuntimeOperationGate';
import type { ICompetitionStartReadiness } from '@/main/shared-infra/operations/CompetitionStartReadiness';
import type { IParticipantEligibilityReader } from '@/main/shared-infra/operations/ParticipantEligibility';
import type { InferHandlers } from '@sasakiuri/saika-ipc';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';
import { getLaneCompetitionMetadata, getNextSeriesTimer } from './CompetitionSeriesNavigation';

interface Dependencies {
  readonly mqttService: Pick<
    DirectorMqttService,
    | 'getCompetition'
    | 'getClockStartIssues'
    | 'getTimingEvidenceStartIssues'
    | 'getTimedTargetStartIssues'
    | 'createCompetition'
    | 'joinCompetition'
    | 'leaveCompetition'
    | 'assignAthlete'
    | 'resetSession'
    | 'pauseLaneTimer'
    | 'resumeLaneTimer'
    | 'resumeLaneMatch'
    | 'pauseRangeTimers'
    | 'resumeRangeTimers'
    | 'resumeRangeMatch'
    | 'startSighting'
    | 'endSighting'
    | 'startMatch'
    | 'startTimedTarget'
    | 'recordTimedTargetUnload'
    | 'cancelTimedTarget'
    | 'advanceSeries'
    | 'finishCompetition'
  >;
  readonly controlled: RuntimeOperationGate['controlled'];
  readonly preconditions: CompetitionDefinitionPreconditions;
  readonly competitionDataGuard: ICompetitionDataGuard;
  readonly participantEligibilityReader: IParticipantEligibilityReader;
  readonly commandBus: Pick<CommandBus, 'execute'>;
  readonly queryBus: Pick<QueryBus, 'execute'>;
  readonly competitionStartReadiness: ICompetitionStartReadiness;
}

type ControlHandlers = Pick<
  InferHandlers<typeof mqttContract>,
  | 'createCompetition'
  | 'joinCompetition'
  | 'leaveCompetition'
  | 'assignAthlete'
  | 'resetSession'
  | 'pauseLaneTimer'
  | 'resumeLaneTimer'
  | 'resumeLaneMatch'
  | 'pauseRangeTimers'
  | 'resumeRangeTimers'
  | 'resumeRangeMatch'
  | 'startSighting'
  | 'endSighting'
  | 'startMatch'
  | 'startTimedTarget'
  | 'recordTimedTargetUnload'
  | 'cancelTimedTarget'
  | 'advanceSeries'
  | 'finishCompetition'
>;

type Handlers = Pick<InferHandlers<typeof mqttContract>, 'getStartReadiness'> & ControlHandlers;

export function createCompetitionControlHandlers({
  mqttService,
  controlled,
  preconditions,
  competitionDataGuard,
  participantEligibilityReader,
  commandBus,
  queryBus,
  competitionStartReadiness,
}: Dependencies): Handlers {
  return {
    getStartReadiness: async (input) => {
      const competition = mqttService.getCompetition(input.competitionId);
      if (!competition) throw new Error('Competition not found');
      const scope = { ...input, laneIds: competition.laneIds };
      return {
        ...scope,
        checkedAt: new Date().toISOString(),
        issues: [
          ...competitionStartReadiness.getStartIssues(scope),
          ...mqttService.getClockStartIssues(scope.laneIds),
          ...mqttService.getTimingEvidenceStartIssues(scope.laneIds),
          ...(preconditions.definitionOf(competition).timedTarget
            ? mqttService.getTimedTargetStartIssues(scope.laneIds)
            : []),
        ],
      };
    },
    ...controlled<ControlHandlers>({
      createCompetition: async (input) => {
        const definition = preconditions.definitionOf(input);
        const metadata = getLaneCompetitionMetadata(definition);
        const matchStage = definition.config.stages.find((stage) => stage.type === 'match');
        const shotsPerSeries = matchStage?.series[0]?.shots ?? 0;
        if (!matchStage || shotsPerSeries <= 0) {
          throw new Error(`Competition type ${definition.id} has no MQTT-compatible match stage`);
        }
        return mqttService.createCompetition({
          competitionTypeId: definition.id,
          competitionTypeName: definition.name,
          discipline: metadata.discipline,
          roundName: definition.config.name,
          competitionUnit: definition.teamFormat === 'MIXED_PAIR' ? 'MIXED_TEAM' : 'INDIVIDUAL',
          definitionBinding: {
            protocolVersion: 1,
            compatibilityMode: definition.compatibilityMode ?? (definition.rulePackIdentity ? 'REQUIRED' : 'ADVISORY'),
            ...(definition.rulePackIdentity ? { rulePack: definition.rulePackIdentity } : {}),
          },
          acc: metadata.acc,
          shotsPerSeries,
          totalSeries: definition.resultFormat.totalSeries,
          totalShots: definition.resultFormat.totalShots,
          // joinCompetition publishes the provisional membership immediately
          // before issuing Lane commands. Keep creation itself recoverable if
          // the renderer exits between the two IPC calls.
          laneIds: [],
        });
      },
      joinCompetition: (input) => mqttService.joinCompetition(input),
      leaveCompetition: async (input) => {
        for (const laneId of input.laneIds) {
          competitionDataGuard.assertAllowed({ operation: 'LEAVE_LANE', competitionId: input.competitionId, laneId });
        }
        return mqttService.leaveCompetition(input);
      },
      assignAthlete: async (input) => {
        if (input.athlete && !input.athlete.id.startsWith('manual-')) {
          assertParticipantEligible(participantEligibilityReader, input.athlete.id);
        }
        return mqttService.assignAthlete(input);
      },
      resetSession: async (input) => {
        competitionDataGuard.assertAllowed({
          operation: 'RESET_LANE_SESSION',
          competitionId: input.competitionId,
          laneId: input.laneId,
        });
        return mqttService.resetSession(input);
      },
      pauseLaneTimer: (input) => mqttService.pauseLaneTimer(input),
      resumeLaneTimer: (input) => mqttService.resumeLaneTimer(input),
      resumeLaneMatch: (input) => mqttService.resumeLaneMatch(input),
      pauseRangeTimers: (input) => mqttService.pauseRangeTimers(input),
      resumeRangeTimers: (input) => mqttService.resumeRangeTimers(input),
      resumeRangeMatch: (input) => mqttService.resumeRangeMatch(input),
      startSighting: async ({ acknowledgedRequirementIds, ...input }) => {
        const competition = preconditions.requireCompetition(input.competitionId);
        if (competition.phase === 'NOT_STARTED') {
          preconditions.assertPhaseStartAcknowledged(
            preconditions.definitionOf(competition),
            'SIGHTING',
            acknowledgedRequirementIds,
          );
        }
        return mqttService.startSighting(input);
      },
      endSighting: (input) => mqttService.endSighting(input),
      startMatch: async ({ acknowledgedRequirementIds, ...input }) => {
        const competition = preconditions.requireCompetition(input.competitionId);
        const definition = preconditions.definitionOf(competition);
        preconditions.assertMatchTimer(definition, input.durationSeconds);
        if (competition.phase === 'SIGHTING_COMPLETE') {
          preconditions.assertPhaseStartAcknowledged(definition, 'MATCH', acknowledgedRequirementIds);
        }
        return mqttService.startMatch(input);
      },
      startTimedTarget: async (input) => {
        const competition = preconditions.requireCompetition(input.competitionId);
        preconditions.assertTimedTargetProgram(preconditions.definitionOf(competition), input);
        return mqttService.startTimedTarget(input);
      },
      recordTimedTargetUnload: (input) => mqttService.recordTimedTargetUnload(input),
      cancelTimedTarget: (input) => mqttService.cancelTimedTarget(input),
      advanceSeries: async (input) => {
        const definition = preconditions.definitionOf(preconditions.requireCompetition(input.competitionId));
        return mqttService.advanceSeries({
          ...input,
          nextSeriesTimer: getNextSeriesTimer(definition, input.stageIndex, input.fromSeriesIndex),
        });
      },
      finishCompetition: async (input) => {
        const competition = preconditions.requireCompetition(input.competitionId);

        if (input.resultContext && !competition.cleanupPreparedAt) {
          if (competition.phase !== 'MATCH' && competition.phase !== 'MATCH_COMPLETE') {
            throw new Error(
              `Cannot publish results while competition ${input.competitionId} is in phase ${competition.phase}`,
            );
          }
          const event = await queryBus.execute(GetEventByIdToken, { eventId: input.resultContext.eventId });
          if (event && event.eventType !== competition.competitionTypeId) {
            throw new Error(
              `Selected event uses competition type ${event.eventType}, but the active competition uses ${competition.competitionTypeId}`,
            );
          }
        }

        let resultPublication: PublishResultsResponse | undefined;
        const resultContext = input.resultContext;
        const beforeCleanup = resultContext
          ? async (lanes: CompetitionResultLane[]) => {
              try {
                resultPublication = await commandBus.execute(resultPublicationToken(competition), {
                  competitionId: input.competitionId,
                  competitionTypeId: competition.competitionTypeId,
                  eventId: resultContext.eventId,
                  relayNumber: resultContext.relayNumber,
                  lanes,
                });
                return resultPublication.errors.length === 0;
              } catch (error) {
                resultPublication = {
                  savedCount: 0,
                  errors: [error instanceof Error ? error.message : String(error)],
                };
                return false;
              }
            }
          : undefined;
        const beforeDataClear = () =>
          competitionDataGuard.assertAllowed({
            operation: 'CLEAR_COMPETITION_DATA',
            competitionId: input.competitionId,
          });
        const result = await mqttService.finishCompetition({
          competitionId: input.competitionId,
          beforeCleanup,
          beforeDataClear,
        });
        return resultPublication ? { ...result, resultPublication } : result;
      },
    }),
  };
}

/** Final and Mixed Team Final results have their own publication commands; other rounds share one. */
function resultPublicationToken(competition: CompetitionStatePayload) {
  if (roundTypeOf(competition) !== 'Final') return PublishMqttResultsToken;
  return competition.competitionUnit === 'MIXED_TEAM'
    ? PublishMqttMixedTeamFinalResultsToken
    : PublishMqttFinalResultsToken;
}
