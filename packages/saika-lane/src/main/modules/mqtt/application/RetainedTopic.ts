// SPDX-License-Identifier: MIT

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
