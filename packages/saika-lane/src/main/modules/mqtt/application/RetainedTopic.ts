// SPDX-License-Identifier: Apache-2.0
import type { LaneAssignmentPublisher } from './LaneAssignmentPublisher';
import type { LaneCompetitionStatePublisher } from './LaneCompetitionStatePublisher';
import type { LaneScorePublisher } from './LaneScorePublisher';
import type { QualificationRecoveryStatePublisher } from './QualificationRecoveryStatePublisher';
import type { TimedTargetStatePublisher } from './TimedTargetStatePublisher';

/** A retained topic under the Lane's own ID. */
export interface LaneRetainedTopic {
  /**
   * - `lane`: published even before startup is READY.
   * - `ready`: published once startup is READY.
   */
  readonly scope: 'lane' | 'ready';
  readonly publish: () => Promise<void>;
}

/** A retained topic the Lane publishes for a competition, cleared when the Lane leaves it. */
export interface CompetitionRetainedTopic {
  /**
   * - `competition`: the republish publishes these together for the active competition.
   * - `assignment`: the republish publishes it after the `competition` topics.
   */
  readonly scope: 'competition' | 'assignment';
  readonly publish: (competitionId: string) => Promise<void>;
  /** Also publishes the latest state when the Lane connects once startup is READY. */
  readonly publishOnConnect?: () => Promise<void>;
  /** Removes the retained topic after the publications already queued for it. */
  readonly clear: (competitionId: string, laneId: string) => Promise<void>;
}

/**
 * One entry of the ordered list of retained topics that the connect sequence and the retained republish
 * publish. Within a scope, topics are published, and competition topics cleared, in list order.
 */
export type RetainedTopic = LaneRetainedTopic | CompetitionRetainedTopic;

export function isCompetitionTopic(topic: RetainedTopic): topic is CompetitionRetainedTopic {
  return topic.scope === 'competition' || topic.scope === 'assignment';
}

/** The publishers of the Lane's retained topics. */
export interface LaneRetainedTopicPublishers {
  readonly safetyState: { publishCurrentState(): Promise<void> };
  readonly rangeOfficerRequest: { publishCurrentState(): Promise<void> };
  readonly qualificationMalfunctionSignal: { publishCurrentState(): Promise<void> };
  readonly estComplaintSignal: { publishCurrentState(): Promise<void> };
  readonly competitionState: Pick<LaneCompetitionStatePublisher, 'publishCurrentState' | 'clear'>;
  readonly score: Pick<LaneScorePublisher, 'publishCurrentScore' | 'clear'>;
  readonly assignment: Pick<LaneAssignmentPublisher, 'publishCurrentAssignment' | 'clear'>;
  readonly timedTargetState: Pick<TimedTargetStatePublisher, 'publishCurrentState' | 'clear'>;
  readonly qualificationRecoveryState: Pick<QualificationRecoveryStatePublisher, 'publishCurrentState' | 'clear'>;
}

/**
 * Every retained topic the connect sequence and the retained republish publish, in publication order. The
 * competition topics are also cleared in this order when the Lane leaves the competition.
 */
export function laneRetainedTopics(publishers: LaneRetainedTopicPublishers): readonly RetainedTopic[] {
  const {
    safetyState,
    rangeOfficerRequest,
    qualificationMalfunctionSignal,
    estComplaintSignal,
    competitionState,
    score,
    assignment,
    timedTargetState,
    qualificationRecoveryState,
  } = publishers;
  return [
    { scope: 'lane', publish: () => safetyState.publishCurrentState() },
    { scope: 'ready', publish: () => rangeOfficerRequest.publishCurrentState() },
    { scope: 'ready', publish: () => qualificationMalfunctionSignal.publishCurrentState() },
    { scope: 'ready', publish: () => estComplaintSignal.publishCurrentState() },
    {
      scope: 'competition',
      publish: () => competitionState.publishCurrentState(),
      clear: (competitionId, laneId) => competitionState.clear(competitionId, laneId),
    },
    {
      scope: 'competition',
      publish: () => score.publishCurrentScore(),
      clear: (competitionId, laneId) => score.clear(competitionId, laneId),
    },
    {
      scope: 'assignment',
      publish: (competitionId) => assignment.publishCurrentAssignment(competitionId),
      clear: (competitionId, laneId) => assignment.clear(competitionId, laneId),
    },
    {
      scope: 'competition',
      publish: (competitionId) => timedTargetState.publishCurrentState(competitionId),
      publishOnConnect: () => timedTargetState.publishCurrentState(),
      clear: (competitionId, laneId) => timedTargetState.clear(competitionId, laneId),
    },
    {
      scope: 'competition',
      publish: (competitionId) => qualificationRecoveryState.publishCurrentState(competitionId),
      publishOnConnect: () => qualificationRecoveryState.publishCurrentState(),
      clear: (competitionId, laneId) => qualificationRecoveryState.clear(competitionId, laneId),
    },
  ];
}
