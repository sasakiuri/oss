// SPDX-License-Identifier: Apache-2.0
import { compareUtcInstants } from '@/main/domain/compareUtcInstants';
import type { CompetitionStartScope } from '@/main/shared-infra/operations/CompetitionStartReadiness';
import { CompetitionCuePayloadSchema, type CompetitionCuePayload } from '@sasakiuri/saika-protocol/CompetitionCue';
import {
  CompetitionStatePayloadSchema,
  type CompetitionPhase,
  type CompetitionStatePayload,
} from '@sasakiuri/saika-protocol/CompetitionState';
import { laneRetainedCompetitionTopics, mqttTopics } from '@sasakiuri/saika-protocol/topics';

import { ROUND_TYPES, type RoundType } from '@/shared/competitionTypes/CompetitionTypeDefinition';

import type { IMqttTransport } from '../domain/IMqttTransport';

import type { CompetitionExpiryScheduler } from './CompetitionExpiryScheduler';
import type { DirectorLaneReadiness } from './DirectorLaneReadiness';
import type { DirectorMqttConnection } from './DirectorMqttConnection';
import type { DirectorMqttState } from './DirectorMqttState';
import type { DirectorLaneSnapshot, DirectorMqttCallbacks } from './DirectorMqttTypes';

type CompetitionStatePatch = Partial<
  Pick<
    CompetitionStatePayload,
    | 'laneIds'
    | 'transferredSourceLaneIds'
    | 'pendingJoinLaneIds'
    | 'pendingSightingLaneIds'
    | 'phase'
    | 'startedAt'
    | 'finishedAt'
    | 'activeTimer'
    | 'pendingTimer'
    | 'cleanupPreparedAt'
  >
>;

interface CompetitionStateRegistryDependencies {
  readonly state: DirectorMqttState;
  readonly readiness: Pick<DirectorLaneReadiness, 'assertTimedCommandReadiness' | 'assertTimedTargetReadiness'>;
  readonly expiry: Pick<CompetitionExpiryScheduler, 'restore' | 'clear'>;
  readonly connection: Pick<DirectorMqttConnection, 'assertConnected' | 'isConnected' | 'ready'>;
  readonly transport: Pick<IMqttTransport, 'publish'>;
  readonly callbacks: Pick<DirectorMqttCallbacks, 'assertPhaseStartAllowed'>;
  onStateChanged(): void;
}

/** The round a competition runs; its retained round name is the definition's round type. */
export function roundTypeOf(state: Pick<CompetitionStatePayload, 'roundName'>): RoundType | null {
  return ROUND_TYPES.find((roundType) => roundType === state.roundName) ?? null;
}

// Both values are parsed by the same schema. A broker echo is a new object and omits undefined fields.
// Publication timestamps alone cannot distinguish two updates made in the same millisecond.
function samePublication(
  left: CompetitionStatePayload | undefined,
  right: CompetitionStatePayload | undefined,
): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/**
 * The competition states Director retains on the broker, and the preconditions control workflows
 * check against them before sending a command.
 */
export class CompetitionStateRegistry {
  private activeId: string | null = null;
  private session = 0;

  constructor(private readonly dependencies: CompetitionStateRegistryDependencies) {}

  get activeCompetitionId(): string | null {
    return this.activeId;
  }

  requireCompetition(competitionId: string): CompetitionStatePayload {
    const state = this.dependencies.state.getCompetition(competitionId);
    if (!state) throw new Error(`MQTT competition not found: ${competitionId}`);
    return state;
  }

  requireCompetitionPhase(competitionId: string, phase: CompetitionPhase, operation: string): CompetitionStatePayload {
    const state = this.requireCompetition(competitionId);
    if (state.phase !== phase) {
      throw new Error(`Cannot ${operation} while competition ${competitionId} is in phase ${state.phase}`);
    }
    return state;
  }

  requireCompetitionLane(competitionId: string, laneId: string): void {
    const state = this.requireCompetition(competitionId);
    if (!state.laneIds.includes(laneId)) {
      throw new Error(`Lane ${laneId} is not joined to competition ${competitionId}`);
    }
  }

  getLane(laneId: string): DirectorLaneSnapshot | undefined {
    return this.dependencies.state.getLane(laneId);
  }

  assertConnected(): void {
    this.dependencies.connection.assertConnected();
  }

  assertSafetyCleared(laneIds: readonly string[], operation: string): void {
    const stopped = laneIds.filter((laneId) => this.getLane(laneId)?.safetyState?.status === 'STOPPED');
    if (stopped.length > 0) {
      throw new Error(`Cannot ${operation}; safety STOP is active on Lane(s): ${stopped.join(', ')}`);
    }
  }

  assertTimedCommandReadiness(laneIds: readonly string[]): void {
    this.dependencies.readiness.assertTimedCommandReadiness(laneIds);
  }

  assertTimedTargetReadiness(laneIds: readonly string[]): void {
    this.dependencies.readiness.assertTimedTargetReadiness(laneIds);
  }

  assertPhaseStartAllowed(scope: CompetitionStartScope): void {
    this.dependencies.callbacks.assertPhaseStartAllowed?.(scope);
  }

  assertLanesAvailableForCompetition(competitionId: string, laneIds: readonly string[]): void {
    for (const laneId of laneIds) {
      const conflictingCompetition = this.dependencies.state
        .getCompetitions()
        .find((competition) => competition.competitionId !== competitionId && competition.laneIds.includes(laneId));
      if (conflictingCompetition) {
        throw new Error(
          `Lane ${laneId} is already joined to competition ${conflictingCompetition.competitionId} (${conflictingCompetition.competitionTypeId})`,
        );
      }
    }
  }

  updateCompetitionState(state: CompetitionStatePayload, patch: CompetitionStatePatch): CompetitionStatePayload {
    this.assertCurrent(state.competitionId, state);
    const now = new Date().toISOString();
    return CompetitionStatePayloadSchema.parse({
      ...state,
      ...patch,
      // A clock correction must not make our next publication look stale to other subscribers.
      publishedAt: compareUtcInstants(now, state.publishedAt) < 0 ? state.publishedAt : now,
    });
  }

  async publishCompetitionState(state: CompetitionStatePayload): Promise<void> {
    this.assertConnected();
    const validated = CompetitionStatePayloadSchema.parse(state);
    const session = this.session;
    const previous = this.dependencies.state.getCompetition(validated.competitionId);
    await this.dependencies.transport.publish(
      mqttTopics.competitionState(validated.competitionId),
      JSON.stringify(validated),
      { qos: 1, retain: true },
    );
    if (this.session !== session) throw new Error('MQTT session changed while publishing competition state');
    this.assertConnected();
    this.assertCurrent(validated.competitionId, previous, validated);
    this.dependencies.state.setCompetition(validated);
    this.dependencies.expiry.restore(validated);
    this.refreshProjection();
  }

  /** Publishes the retained competition state with the patch applied. */
  retainCompetitionState(state: CompetitionStatePayload, patch: CompetitionStatePatch): Promise<void> {
    return this.publishCompetitionState(this.updateCompetitionState(state, patch));
  }

  /** Retains the Final script cue of a competition for every Lane and display. */
  async publishCue(cue: CompetitionCuePayload): Promise<CompetitionCuePayload> {
    this.assertConnected();
    this.requireCompetition(cue.competitionId);
    cue.targetLaneIds?.forEach((laneId) => this.requireCompetitionLane(cue.competitionId, laneId));
    const validated = CompetitionCuePayloadSchema.parse(cue);
    await this.dependencies.transport.publish(
      mqttTopics.competitionCue(validated.competitionId),
      JSON.stringify(validated),
      { qos: 1, retain: true },
    );
    return validated;
  }

  /** Clears the retained cue and leaves the competition state unchanged. */
  async clearCue(competitionId: string): Promise<void> {
    this.assertConnected();
    this.requireCompetition(competitionId);
    await this.dependencies.transport.publish(mqttTopics.competitionCue(competitionId), '', { qos: 1, retain: true });
  }

  /** Selects a competition this Director has just created. */
  activate(competitionId: string): void {
    this.activeId = competitionId;
    this.refreshProjection();
  }

  /** Records a retained competition state delivered by the broker; the latest publication becomes active. */
  observe(state: CompetitionStatePayload): void {
    const previous = this.dependencies.state.getCompetition(state.competitionId);
    // Different updates can have equal timestamps. Only a strictly older state is obsolete.
    if (previous && compareUtcInstants(state.publishedAt, previous.publishedAt) < 0) return;
    this.dependencies.state.setCompetition(state);
    if (this.dependencies.connection.ready) this.dependencies.expiry.restore(state);
    this.activeId = this.dependencies.state.getMostRecentCompetitionId();
    this.refreshProjection();
  }

  /** A retry may see the same retained payload in a different broker session. */
  get sessionGeneration(): number {
    return this.session;
  }

  isPublicationCurrent(session: number, state: CompetitionStatePayload): boolean {
    return (
      this.session === session &&
      this.dependencies.connection.isConnected() &&
      samePublication(this.dependencies.state.getCompetition(state.competitionId), state)
    );
  }

  private assertPublicationCurrent(session: number, state: CompetitionStatePayload): void {
    this.assertSession(session);
    this.assertCurrent(state.competitionId, state);
  }

  /** Clears every retained topic of a finished competition, then forgets it. */
  async clearRetainedState(session: number, state: CompetitionStatePayload): Promise<void> {
    this.assertPublicationCurrent(session, state);
    const { competitionId } = state;
    const laneIds = [...new Set(state.laneIds)];
    const { transport } = this.dependencies;
    const retainedTopics = laneIds.flatMap((laneId) => laneRetainedCompetitionTopics(competitionId, laneId));
    retainedTopics.push(mqttTopics.competitionCue(competitionId));
    const outcomes = await Promise.allSettled(
      retainedTopics.map((topic) => transport.publish(topic, '', { qos: 1, retain: true })),
    );

    const rejected = outcomes.filter((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
    if (rejected.length > 0) {
      throw new Error(`Failed to clear ${rejected.length} retained MQTT competition topic(s)`);
    }

    this.assertPublicationCurrent(session, state);
    try {
      await transport.publish(mqttTopics.competitionState(competitionId), '', { qos: 1, retain: true });
    } catch {
      throw new Error('Failed to clear 1 retained MQTT competition topic(s)');
    }

    // The broker may echo our deletion before acknowledging it.
    this.assertSession(session);
    if (!this.dependencies.state.getCompetition(competitionId)) return;
    this.assertCurrent(competitionId, state);
    this.forget(competitionId);
  }

  /** Drops a cleared competition from the read model, its expiry timer and its cleanup Lanes. */
  forget(competitionId: string): void {
    this.dependencies.state.removeCompetition(competitionId);
    this.dependencies.expiry.clear(competitionId);
    if (this.activeId === competitionId) this.activeId = this.dependencies.state.getMostRecentCompetitionId();
    this.refreshProjection();
  }

  reset(): void {
    this.session += 1;
    this.activeId = null;
  }

  private assertSession(session: number): void {
    if (this.session !== session) throw new Error('MQTT session changed while finishing competition');
    this.assertConnected();
  }

  private assertCurrent(
    competitionId: string,
    expected: CompetitionStatePayload | undefined,
    echo?: CompetitionStatePayload,
  ): void {
    const current = this.dependencies.state.getCompetition(competitionId);
    if (!samePublication(current, expected) && !(echo && samePublication(current, echo))) {
      throw new Error(`Competition state changed during the operation: ${competitionId}`);
    }
  }

  private refreshProjection(): void {
    this.dependencies.state.projectCompetitionLaneData();
    this.dependencies.onStateChanged();
  }
}
