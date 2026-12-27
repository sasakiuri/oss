// SPDX-License-Identifier: Apache-2.0
import { timeoutDelay } from '@/main/shared-infra/timeoutDelay';
import { requiredText } from '@/main/shared-infra/validation';

import { evaluateTimedTargetShot } from '../domain/evaluateTimedTargetShot';
import type { ITimedTargetCommandPause, UnloadObservationInput } from '../domain/ITimedTargetCommandPause';
import type {
  ITimedTargetControl,
  ITimedTargetStateSink,
  TimedTargetEnforcementMode,
  TimedTargetShotDecision,
  TimedTargetState,
} from '../domain/ITimedTargetControl';
import type {
  ITimedTargetSequenceRepository,
  TimedTargetSequenceRecord,
} from '../domain/ITimedTargetSequenceRepository';
import type { IShotTimingPolicy } from '../domain/ShotTimingPolicy';
import {
  isTerminalTimedTargetPhase,
  buildTimedTargetSchedule,
  projectTimedTargetSchedule,
  serializeTimedTargetSchedule,
} from '../domain/TimedTargetSchedule';

export interface TimedTargetClock {
  now(): Date;
  setTimeout(callback: () => void, delayMilliseconds: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

const systemClock: TimedTargetClock = {
  now: () => new Date(),
  setTimeout: (callback, delayMilliseconds) => setTimeout(callback, delayMilliseconds),
  clearTimeout: (handle) => clearTimeout(handle),
};

export class TimedTargetSequenceService implements ITimedTargetControl {
  private transitionTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly repository: ITimedTargetSequenceRepository,
    private readonly sink: ITimedTargetStateSink,
    readonly enforcementMode: TimedTargetEnforcementMode = 'REQUIRED',
    private readonly clock: TimedTargetClock = systemClock,
    private readonly commandPause?: ITimedTargetCommandPause,
    private readonly shotTimingPolicy?: IShotTimingPolicy,
  ) {}

  get timingSettings() {
    return this.shotTimingPolicy?.settings;
  }

  start(input: Parameters<ITimedTargetControl['start']>[0]): TimedTargetState {
    const requestedSchedule = buildTimedTargetSchedule(input);
    const existing = this.repository.findBySequenceId(input.sequenceId);
    if (existing) {
      if (serializeTimedTargetSchedule(existing.schedule) !== serializeTimedTargetSchedule(requestedSchedule)) {
        throw new Error(`Timed target sequence ID ${input.sequenceId} is already bound to a different schedule`);
      }
      // An identical retry reads the recorded result without firing another completion event.
      if (existing.terminalStatus !== null) return this.toState(existing, this.clock.now());
      if (!this.ownsTarget(existing)) throw new Error('Timed target sequence is no longer current');
      return this.activate(existing);
    }

    // The Lane has one physical target and one transition timer, even across competition changes.
    const current = this.currentSequence();
    if (current?.terminalStatus === null) {
      throw new Error(`Timed target sequence ${current.schedule.sequenceId} is still active`);
    }
    const latest = this.sequenceFor(input.competitionId, current);
    if (latest) {
      const pause = this.commandPause?.assess(latest, input.loadAt);
      if (pause?.blocked) throw new Error('Record UNLOAD and wait for the required command pause before LOAD');
      const nextLoadAllowedAt = this.effectiveNextLoadAllowedAt(latest);
      if (input.loadAt.getTime() < nextLoadAllowedAt.getTime()) {
        throw new Error(`Next LOAD is not permitted before ${nextLoadAllowedAt.toISOString()}`);
      }
    }

    const now = this.clock.now();
    this.repository.appendStarted(requestedSchedule, now);
    const record = this.repository.findBySequenceId(requestedSchedule.sequenceId);
    if (!record) throw new Error('Timed target sequence could not be restored after start');
    return this.activate(record);
  }

  recordUnload(input: UnloadObservationInput): TimedTargetState {
    if (!this.commandPause) throw new Error('Command observation journal is unavailable');
    const initial = this.repository.findBySequenceId(input.sequenceId);
    if (!initial) throw new Error('UNLOAD sequence does not exist');
    const record = this.currentSequence();
    if (!record || record.schedule.sequenceId !== input.sequenceId)
      throw new Error('UNLOAD sequence is no longer current');
    const now = this.clock.now();
    this.commandPause.recordUnload(record, input, now);
    const state = this.toState(record, now);
    this.publish(state);
    return state;
  }

  cancel(input: Parameters<ITimedTargetControl['cancel']>[0]): TimedTargetState {
    const record = this.repository.findBySequenceId(input.sequenceId);
    if (!record) throw new Error(`Timed target sequence ${input.sequenceId} does not exist`);
    if (record.terminalStatus === 'CANCELLED') return this.toState(record, this.clock.now());
    const cancelledAt = input.cancelledAt ?? this.clock.now();
    const ownsTarget = this.ownsTarget(record);
    if (record.terminalStatus === 'COMPLETED' || this.completeIfElapsed(record, cancelledAt, ownsTarget)) {
      throw new Error('A completed timed target sequence cannot be cancelled');
    }
    this.repository.appendTerminal({
      sequenceId: input.sequenceId,
      status: 'CANCELLED',
      reason: requiredText(input.reason, 'Cancellation reason'),
      occurredAt: cancelledAt,
      recordedAt: this.clock.now(),
    });
    if (ownsTarget) this.clearTransitionTimer();
    const cancelled = this.repository.findBySequenceId(input.sequenceId)!;
    const state = this.toState(cancelled, cancelledAt);
    if (ownsTarget) this.publish(state);
    return state;
  }

  getState(competitionId?: string): TimedTargetState | null {
    const latest = this.sequenceFor(competitionId);
    if (!latest) return null;
    const now = this.clock.now();
    if (latest.terminalStatus !== null) return this.toState(latest, now);
    return this.completeIfElapsed(latest, now) ?? this.activate(latest);
  }

  tryAcceptShot(input: Parameters<ITimedTargetControl['tryAcceptShot']>[0]): TimedTargetShotDecision {
    const latest = this.sequenceFor(input.competitionId);
    const contextual =
      latest?.schedule.stageIndex === input.stageIndex && latest.schedule.seriesIndex === input.seriesIndex
        ? latest
        : null;

    const { decision, acceptance } = evaluateTimedTargetShot(
      input,
      contextual,
      this.enforcementMode,
      this.shotTimingPolicy,
    );
    if (acceptance) {
      this.repository.appendAcceptedShot({
        id: crypto.randomUUID(),
        sequenceId: acceptance.sequenceId,
        observationId: input.observationId,
        exposureIndex: acceptance.exposureIndex,
        firedAt: input.firedAt,
        recordedAt: this.clock.now(),
      });
      const updated = this.repository.findBySequenceId(acceptance.sequenceId)!;
      const now = this.clock.now();
      if (updated.terminalStatus === null && !this.completeIfElapsed(updated, now)) {
        this.publish(this.toState(updated, now));
      }
    }
    return decision;
  }

  restore(): void {
    const latest = this.repository.findLatest();
    if (!latest) return;
    this.activate(latest);
  }

  dispose(): void {
    this.clearTransitionTimer();
  }

  private activate(record: TimedTargetSequenceRecord): TimedTargetState {
    const now = this.clock.now();
    const completed = this.completeIfElapsed(record, now);
    if (completed) return completed;
    this.clearTransitionTimer();
    const state = this.toState(record, now);
    if (state.nextTransitionAt) {
      const delay = timeoutDelay(state.nextTransitionAt.getTime(), this.clock.now().getTime());
      this.transitionTimer = this.clock.setTimeout(() => {
        this.transitionTimer = null;
        const current = this.repository.findBySequenceId(record.schedule.sequenceId);
        if (current) this.activate(current);
      }, delay);
    }
    // A synchronous listener may cancel the sequence or dispose its timer.
    this.publish(state);
    return state;
  }

  private ownsTarget(record: TimedTargetSequenceRecord): boolean {
    return this.repository.findLatest()?.schedule.sequenceId === record.schedule.sequenceId;
  }

  private sequenceFor(
    competitionId?: string,
    current = this.repository.findLatest(),
  ): TimedTargetSequenceRecord | null {
    if (!competitionId || !current || current.schedule.competitionId === competitionId) return current;
    const previous = this.repository.findLatest(competitionId);
    // Older databases can have overlapping open sequences. Only closed history remains available for late evidence.
    return previous?.terminalStatus === null ? null : previous;
  }

  private currentSequence(): TimedTargetSequenceRecord | null {
    const current = this.repository.findLatest();
    if (current?.terminalStatus === null && this.completeIfElapsed(current, this.clock.now())) {
      // A synchronous completion listener may already have armed the next sequence.
      return this.repository.findLatest();
    }
    return current;
  }

  /** Whichever operation observes the end first must also notify the competition and stop the pending callback. */
  private completeIfElapsed(record: TimedTargetSequenceRecord, at: Date, ownsTarget = true): TimedTargetState | null {
    const elapsed = at.getTime() >= record.schedule.completesAt.getTime();
    if (record.terminalStatus !== null || !elapsed) return null;
    this.repository.appendTerminal({
      sequenceId: record.schedule.sequenceId,
      status: 'COMPLETED',
      reason: 'All valid EST recording windows elapsed',
      occurredAt: record.schedule.completesAt,
      recordedAt: this.clock.now(),
    });
    if (ownsTarget) this.clearTransitionTimer();
    const completed = this.repository.findBySequenceId(record.schedule.sequenceId)!;
    const state = this.toState(completed, at);
    if (ownsTarget) this.publish(state);
    return state;
  }

  private toState(record: TimedTargetSequenceRecord, at: Date): TimedTargetState {
    const projected = projectTimedTargetSchedule(record.schedule, at);
    // A clock correction cannot reopen an exposure once its terminal event is recorded.
    const phase = record.terminalStatus === 'COMPLETED' ? 'COMPLETE' : (record.terminalStatus ?? projected.phase);
    const terminal = isTerminalTimedTargetPhase(phase);
    const exposureIndex = terminal ? null : projected.exposureIndex;
    return Object.freeze({
      sequenceId: record.schedule.sequenceId,
      competitionId: record.schedule.competitionId,
      programId: record.schedule.programId,
      programLabel: record.schedule.programLabel,
      purpose: record.schedule.purpose,
      stageIndex: record.schedule.stageIndex,
      seriesIndex: record.schedule.seriesIndex,
      targetProfileId: record.schedule.targetProfileId,
      ruleReference: record.schedule.ruleReference,
      phase,
      signal: terminal ? 'RED' : projected.signal,
      shotWindowOpen: !terminal && projected.shotWindowOpen,
      exposureIndex,
      exposureCount: record.schedule.exposures.length,
      acceptedShotsInExposure:
        exposureIndex === null ? 0 : record.acceptedShots.filter((shot) => shot.exposureIndex === exposureIndex).length,
      loadAt: new Date(record.schedule.loadAt.getTime()),
      attentionAt: new Date(record.schedule.attentionAt.getTime()),
      completesAt: new Date(record.schedule.completesAt.getTime()),
      nextLoadAllowedAt: this.effectiveNextLoadAllowedAt(record),
      nextTransitionAt: !terminal && projected.nextTransitionAt ? new Date(projected.nextTransitionAt.getTime()) : null,
      terminalReason: record.terminalReason,
      ...(this.timingSettings ? { timingSettings: this.timingSettings } : {}),
      ...(this.commandPause ? { commandPause: this.commandPause.assess(record, at) } : {}),
      ...(record.schedule.executionContext
        ? { executionContext: Object.freeze({ ...record.schedule.executionContext }) }
        : {}),
    });
  }

  private effectiveNextLoadAllowedAt(record: TimedTargetSequenceRecord): Date {
    if (record.terminalStatus !== 'CANCELLED' || !record.terminalAt) {
      const pause = this.commandPause?.assess(record, this.clock.now());
      return new Date(
        Math.max(
          record.schedule.nextLoadAllowedAt.getTime(),
          pause?.mode === 'REQUIRED' && pause.nextLoadAllowedAt ? Date.parse(pause.nextLoadAllowedAt) : 0,
        ),
      );
    }
    const pauseMilliseconds = record.schedule.nextLoadAllowedAt.getTime() - record.schedule.completesAt.getTime();
    const pause = this.commandPause?.assess(record, this.clock.now());
    return new Date(
      Math.max(
        record.terminalAt.getTime() + pauseMilliseconds,
        pause?.mode === 'REQUIRED' && pause.nextLoadAllowedAt ? Date.parse(pause.nextLoadAllowedAt) : 0,
      ),
    );
  }

  private publish(state: TimedTargetState): void {
    try {
      this.sink.publish(state);
    } catch {
      // A renderer, MQTT, or physical-output adapter must not corrupt the
      // authoritative schedule or reopen a shot window when it fails.
    }
  }

  private clearTransitionTimer(): void {
    if (!this.transitionTimer) return;
    this.clock.clearTimeout(this.transitionTimer);
    this.transitionTimer = null;
  }
}

export function timedTargetEnforcementModeFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): TimedTargetEnforcementMode {
  const value = environment.SAIKA_TIMED_TARGET_ENFORCEMENT?.trim().toUpperCase();
  if (!value) return 'REQUIRED';
  if (value === 'DISABLED' || value === 'ADVISORY' || value === 'REQUIRED') return value;
  throw new Error('SAIKA_TIMED_TARGET_ENFORCEMENT must be DISABLED, ADVISORY, or REQUIRED');
}
