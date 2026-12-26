// SPDX-License-Identifier: Apache-2.0
import { assertSeriesTimerOpen } from '@/main/domain/competitionTimer';
import type { FinalResultDeclarationService } from '@/main/modules/result-publication';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';

import type { CompetitionDefinitionPreconditions } from './CompetitionDefinitionPreconditions';

import { getNextSeriesTimer, getPreviousSeriesPosition } from './CompetitionSeriesNavigation';
import type { DirectorMqttService } from './DirectorMqttService';
import type { FinalScriptStepExecutionPort } from './FinalScriptStepExecutor';
import { orderFinalShootOffLaneIds } from './FinalShootOffParticipantOrder';

interface FinalScriptStepScope {
  readonly competitionId: string;
  readonly runId: string;
  readonly iteration: number;
}

interface SeriesPosition {
  readonly stageIndex: number;
  readonly seriesIndex: number;
}

function pendingSeries({ pendingTimer: timer }: CompetitionStatePayload, target: SeriesPosition) {
  if (!timer || timer.stageIndex !== target.stageIndex) return undefined;
  // The opening series starts the MATCH phase, so its pending clock belongs to the whole stage.
  if (timer.action === 'start-match' && timer.timerScope === 'STAGE' && target.seriesIndex === 0) return timer;
  return timer.action === 'timer-started' && timer.timerScope === 'SERIES' && timer.seriesIndex === target.seriesIndex
    ? timer
    : undefined;
}

export interface FinalScriptStepPortDependencies {
  readonly mqttService: Pick<
    DirectorMqttService,
    | 'publishCompetitionCue'
    | 'startSighting'
    | 'endSighting'
    | 'startMatch'
    | 'advanceSeries'
    | 'getLane'
    | 'startShootOff'
    | 'startTimedTarget'
    | 'stopActiveTimer'
    | 'stopShootOff'
  >;
  readonly preconditions: CompetitionDefinitionPreconditions;
  readonly finalResultDeclarationService: Pick<FinalResultDeclarationService, 'getStatus' | 'declare'>;
}

/** Binds the Final script step ports to the MQTT control of one run iteration. */
export function createFinalScriptStepPort(
  scope: FinalScriptStepScope,
  { mqttService, preconditions, finalResultDeclarationService }: FinalScriptStepPortDependencies,
): FinalScriptStepExecutionPort {
  const { competitionId } = scope;
  const requireCompetition = () => preconditions.requireCompetition(competitionId);
  const laneStateAtSeries = (laneId: string, target: SeriesPosition) => {
    const state = mqttService.getLane(laneId)?.competitionState;
    return state?.competitionId === competitionId &&
      state.currentStage.index === target.stageIndex &&
      state.currentSeries.index === target.seriesIndex
      ? state
      : undefined;
  };
  const activeFinalLaneIds = (competition: CompetitionStatePayload) =>
    competition.laneIds.filter((laneId) => {
      const state = mqttService.getLane(laneId)?.competitionState;
      return state?.competitionId !== competitionId || state.phase !== 'FINISHED';
    });

  const openSighting: FinalScriptStepExecutionPort['openSighting'] = async (
    durationSeconds,
    acknowledgedRequirementIds,
  ) => {
    const competition = requireCompetition();
    if (competition.phase === 'SIGHTING') {
      const targetLaneIds = competition.pendingSightingLaneIds;
      if (!targetLaneIds?.length) return null;
      return mqttService.startSighting({ competitionId, durationSeconds, targetLaneIds });
    }
    preconditions.assertPhaseStartAcknowledged(
      preconditions.definitionOf(competition),
      'SIGHTING',
      acknowledgedRequirementIds,
    );
    return mqttService.startSighting({ competitionId, durationSeconds });
  };

  return {
    publishCue: async (cue, effect) => {
      if (effect.type !== 'OPEN_FIRING' || effect.purpose !== 'MATCH' || !effect.target) {
        await mqttService.publishCompetitionCue(cue);
        return;
      }
      const target = effect.target;
      const assertOpen = () => {
        const timer = pendingSeries(requireCompetition(), target);
        if (timer) assertSeriesTimerOpen(timer);
      };
      // Reject expired retries immediately and recheck the current timer after waiting for earlier commands.
      assertOpen();
      await mqttService.publishCompetitionCue(cue, assertOpen);
    },
    openSighting,
    closeSighting: async () => {
      const phase = requireCompetition().phase;
      if (phase === 'SIGHTING_COMPLETE' || phase === 'MATCH' || phase === 'MATCH_COMPLETE') return null;
      return mqttService.endSighting({ competitionId });
    },
    openMatch: async (step, acknowledgedRequirementIds) => {
      if (step.effect.type !== 'OPEN_FIRING' || step.effect.purpose !== 'MATCH' || !step.effect.target) {
        throw new Error(`Final step ${step.id} has no MATCH target`);
      }
      const target = step.effect.target;
      const competition = requireCompetition();
      const definition = preconditions.definitionOf(competition);
      const alreadyAtTarget =
        competition.phase === 'MATCH' && competition.laneIds.every((laneId) => laneStateAtSeries(laneId, target));
      if (alreadyAtTarget && !pendingSeries(competition, target)) return null;

      const previous = getPreviousSeriesPosition(definition, target);
      if (!previous) {
        preconditions.assertMatchTimer(definition, step.effect.durationSeconds);
        preconditions.assertPhaseStartAcknowledged(definition, 'MATCH', acknowledgedRequirementIds);
        return mqttService.startMatch({ competitionId, durationSeconds: step.effect.durationSeconds });
      }
      const nextTimer = getNextSeriesTimer(definition, previous.stageIndex, previous.seriesIndex);
      if (
        !nextTimer ||
        nextTimer.stageIndex !== target.stageIndex ||
        nextTimer.seriesIndex !== target.seriesIndex ||
        nextTimer.durationSeconds !== step.effect.durationSeconds
      ) {
        throw new Error(`Final script timer does not match target ${target.stageIndex}:${target.seriesIndex}`);
      }
      return mqttService.advanceSeries({
        competitionId,
        stageIndex: previous.stageIndex,
        fromSeriesIndex: previous.seriesIndex,
        nextSeriesTimer: nextTimer,
      });
    },
    runTimedTarget: async (step, acknowledgedRequirementIds, eligibleLaneIds) => {
      if (step.effect.type !== 'RUN_TIMED_TARGET') {
        throw new Error(`Final step ${step.id} is not a timed-target step`);
      }
      const effect = step.effect;
      let competition = requireCompetition();
      const definition = preconditions.definitionOf(competition);
      if (!definition.timedTarget) {
        throw new Error(`Final step ${step.id} requires an unavailable timed-target capability`);
      }
      const program = definition.timedTarget.programs.find(
        (candidate) => candidate.id === effect.programId && candidate.purpose === effect.purpose,
      );
      if (!program) throw new Error(`Final step ${step.id} timed-target program is unavailable`);

      if (effect.purpose === 'SHOOT_OFF') {
        if (!effect.participantExecution) {
          throw new Error(`Final step ${step.id} has no shoot-off participant execution mode`);
        }
        const activeLaneIds = activeFinalLaneIds(competition);
        const targetLaneIds = [...new Set(eligibleLaneIds)];
        if (targetLaneIds.length < 2) throw new Error('Timed-target shoot-off requires at least two Lanes');
        const inactiveLaneIds = targetLaneIds.filter((laneId) => !activeLaneIds.includes(laneId));
        if (inactiveLaneIds.length > 0) {
          throw new Error(`Timed-target shoot-off selected retired Lane(s): ${inactiveLaneIds.join(', ')}`);
        }

        const orderedLaneIds = orderFinalShootOffLaneIds(
          targetLaneIds,
          effect.participantExecution,
          effect.participantOrder,
          (laneId) => mqttService.getLane(laneId)?.assignment?.athlete?.startNumber,
        );

        return mqttService.startShootOff({
          competitionId,
          runId: scope.runId,
          iteration: scope.iteration,
          timing: {
            type: 'TIMED_TARGET',
            programId: program.id,
            participantExecution: effect.participantExecution,
          },
          shotsPerLane: effect.shotsPerParticipant,
          eligibleLaneIds: orderedLaneIds,
        });
      }

      if (!effect.target) throw new Error(`Final step ${step.id} has no timed-target series target`);
      const target = effect.target;
      const stage = definition.config.stages[target.stageIndex];
      const series = stage?.series[target.seriesIndex];
      if (!stage || !series || stage.type !== 'match') {
        throw new Error(`Final step ${step.id} targets an unavailable timed-target series`);
      }

      if (competition.phase === 'NOT_STARTED' && effect.purpose !== 'SIGHTING') {
        throw new Error('The configured sighting sequence must run before MATCH timed-target firing');
      }
      if (effect.purpose === 'SIGHTING' && (competition.phase === 'NOT_STARTED' || competition.phase === 'SIGHTING')) {
        const preparationDuration =
          definition.config.stages.find((candidate) => candidate.type === 'preparation')?.timer.durationSec ?? 1;
        const sightingStart = await openSighting(preparationDuration, acknowledgedRequirementIds);
        if (sightingStart) {
          assertCommandSucceeded(sightingStart, 'Preparing the Lane sighting stage');
          competition = requireCompetition();
        }
      }
      if (competition.phase === 'SIGHTING') {
        const sightingEnd = await mqttService.endSighting({ competitionId });
        assertCommandSucceeded(sightingEnd, 'Closing the Lane sighting stage');
        competition = requireCompetition();
      }
      if (competition.phase === 'SIGHTING_COMPLETE') {
        preconditions.assertPhaseStartAcknowledged(definition, 'MATCH', acknowledgedRequirementIds);
        const matchStart = await mqttService.startMatch({ competitionId });
        assertCommandSucceeded(matchStart, 'Entering the timed-target MATCH stage');
        competition = requireCompetition();
      }
      if (competition.phase !== 'MATCH') {
        throw new Error(`Timed-target Final cannot run from competition phase ${competition.phase}`);
      }

      const activeLaneIds = activeFinalLaneIds(competition);
      const targetLaneIds = [...new Set(eligibleLaneIds.length > 0 ? eligibleLaneIds : activeLaneIds)];
      if (targetLaneIds.length === 0) throw new Error('Timed-target Final step has no active Lane');
      const inactiveLaneIds = targetLaneIds.filter((laneId) => !activeLaneIds.includes(laneId));
      if (inactiveLaneIds.length > 0) {
        throw new Error(`Timed-target Final step selected retired Lane(s): ${inactiveLaneIds.join(', ')}`);
      }

      const atTarget = targetLaneIds.every((laneId) => {
        const laneState = laneStateAtSeries(laneId, target);
        return laneState?.phase === 'MATCH' && laneState.awaitingSeriesStart !== true;
      });
      if (!atTarget) {
        const previous = getPreviousSeriesPosition(definition, target);
        if (previous) {
          const advanced = await mqttService.advanceSeries({
            competitionId,
            stageIndex: previous.stageIndex,
            fromSeriesIndex: previous.seriesIndex,
          });
          assertCommandSucceeded(advanced, `Advancing to ${target.stageIndex}:${target.seriesIndex}`);
        }
      }

      return mqttService.startTimedTarget({
        competitionId,
        programId: program.id,
        purpose: effect.purpose,
        stageIndex: target.stageIndex,
        seriesIndex: target.seriesIndex,
        targetLaneIds,
      });
    },
    closeMatch: async () => {
      const competition = requireCompetition();
      if (competition.phase === 'MATCH_COMPLETE' || !competition.activeTimer) return null;
      return mqttService.stopActiveTimer({ competitionId });
    },
    openShootOff: async (durationSeconds, shotsPerLane, eligibleLaneIds) =>
      mqttService.startShootOff({
        competitionId,
        runId: scope.runId,
        iteration: scope.iteration,
        timing: { type: 'GENERIC', durationSeconds },
        shotsPerLane,
        eligibleLaneIds,
      }),
    closeShootOff: async (eligibleLaneIds) =>
      mqttService.stopShootOff({ competitionId, runId: scope.runId, iteration: scope.iteration, eligibleLaneIds }),
    declareResults: async (declarationInput) => {
      const current = await finalResultDeclarationService.getStatus(declarationInput.eventId);
      if (current.declaration) {
        if (!current.declarationCurrent || current.issues.length > 0) {
          throw new Error('The existing Final declaration is no longer current or has review blockers');
        }
        return { declarationId: current.declaration.id, replayed: true };
      }
      const declared = await finalResultDeclarationService.declare(declarationInput);
      if (!declared.declaration) throw new Error('The Final result declaration was not persisted');
      return { declarationId: declared.declaration.id, replayed: false };
    },
  };
}

function assertCommandSucceeded(
  result: { success: boolean; lanes: readonly { laneId: string; status: string }[] },
  action: string,
): void {
  if (result.success) return;
  const failed = result.lanes.filter((lane) => lane.status !== 'done').map((lane) => lane.laneId);
  throw new Error(`${action} did not complete on Lane(s): ${failed.join(', ') || 'unknown'}`);
}
