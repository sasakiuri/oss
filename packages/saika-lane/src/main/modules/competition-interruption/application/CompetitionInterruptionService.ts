// SPDX-License-Identifier: Apache-2.0
import { isDeepStrictEqual } from 'node:util';

import { isAthleteTargetSwitchSeries } from '@/main/modules/competition/domain/CompetitionShotModePolicy';
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { resolveCompetitionTargetMode } from '@/main/modules/competition/domain/CompetitionTargetModePolicy';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import { SwitchModeToken } from '@/main/modules/session';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import { Mode } from '@/main/modules/session/domain/Mode';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import { codedError } from '@/main/shared-infra/errors/codedError';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { isInterruptionStopped } from '@/shared/types/LaneInterruptionStatus';

import type {
  ICompetitionInterruptionControl,
  PauseLaneCompetitionInput,
  ResumeLaneCompetitionInput,
  ResumeLaneMatchInput,
} from '../domain/ICompetitionInterruptionControl';
import type { ICompetitionInterruptionRepository } from '../domain/ICompetitionInterruptionRepository';
import { LaneInterruptionRecord } from '../domain/LaneInterruptionRecord';

/** Applies already-authorized interruption commands without deciding the ISSF remedy. */
export class CompetitionInterruptionService implements ICompetitionInterruptionControl {
  private readonly timerResumes = new Map<
    string,
    {
      input: ResumeLaneCompetitionInput;
      pending: LaneInterruptionRecord;
      result: Promise<LaneInterruptionRecord>;
    }
  >();

  private readonly matchResumes = new Map<
    string,
    {
      sighting: LaneInterruptionRecord;
      match: LaneInterruptionRecord;
      result: Promise<LaneInterruptionRecord>;
    }
  >();

  constructor(
    private readonly repository: ICompetitionInterruptionRepository,
    private readonly competitionRepository: ICompetitionRepository,
    private readonly timerService: ICompetitionTimer,
    private readonly commandBus: CommandBus,
    private readonly eventBus: IEventBus,
    private readonly sessionRepository: ISessionRepository,
  ) {
    const clearCompletedInterruption = (event: {
      aggregateId: string;
      type: 'TimerExpired' | 'SeriesCompleted';
    }): void => {
      const current = this.repository.findByCompetitionId(event.aggregateId);
      if (
        current?.status === 'SIGHTING' ||
        current?.status === 'RUNNING_MATCH' ||
        (event.type === 'TimerExpired' && current?.status === 'RESUME_PENDING')
      ) {
        this.repository.delete(event.aggregateId);
      }
    };
    eventBus.on('TimerExpired', clearCompletedInterruption);
    eventBus.on('SeriesCompleted', clearCompletedInterruption);
  }

  async pause(input: PauseLaneCompetitionInput): Promise<LaneInterruptionRecord> {
    const existing = this.repository.findByCompetitionId(input.competitionId);
    if (existing?.interruptionId === input.interruptionId) return existing;
    if (existing?.restartHold) {
      const adopted = LaneInterruptionRecord.create({
        ...existing,
        interruptionId: input.interruptionId,
        resumeAt: undefined,
        authorizedRemainingSeconds: undefined,
        unlimitedSightingShots: undefined,
        restartHold: false,
      });
      this.repository.save(adopted);
      this.emit(adopted);
      return adopted;
    }
    if (existing && existing.status !== 'RUNNING_MATCH') {
      throw new Error(`Lane is already handling interruption ${existing.interruptionId}`);
    }

    await this.requireActiveCompetition(input.competitionId);
    const captured = await this.timerService.pause(input.competitionId);
    const record = LaneInterruptionRecord.create({
      competitionId: input.competitionId,
      interruptionId: input.interruptionId,
      status: 'PAUSED',
      pausedAt: input.pausedAt,
      capturedAt: new Date(),
      capturedRemainingSeconds: captured.remainingSeconds,
      capturedTotalSeconds: captured.totalSeconds,
    });
    this.repository.save(record);
    this.emit(record);
    return record;
  }

  async resume(input: ResumeLaneCompetitionInput, assertStillJoined?: () => void): Promise<LaneInterruptionRecord> {
    const current = this.requireMatching(input.competitionId, input.interruptionId);
    if (current.restartHold) throw new Error('Apply an official Lane pause before resuming the saved run');
    if (current.status === 'SIGHTING') return current;
    if (current.status === 'RUNNING_MATCH') return this.pendingMatchResult(current, assertStillJoined) ?? current;
    if (!isInterruptionStopped(current.status)) {
      throw new Error(`Cannot resume an interruption in status ${current.status}`);
    }

    const active = this.timerResumes.get(input.competitionId);
    if (active && isDeepStrictEqual(current, active.pending) && isDeepStrictEqual(input, active.input)) {
      return this.confirmResume(active.result, assertStillJoined);
    }

    // A different grant supersedes this one. Snapshot the values before the first asynchronous lookup.
    const grant = { ...input, timerStartAt: new Date(input.timerStartAt) };
    const pending = current.prepareResume(grant);
    this.repository.save(pending);
    const result = this.applyTimerGrant(grant, pending, assertStillJoined);
    this.timerResumes.set(grant.competitionId, { input: grant, pending, result });
    try {
      return await result;
    } finally {
      if (this.timerResumes.get(grant.competitionId)?.result === result) this.timerResumes.delete(grant.competitionId);
    }
  }

  private async applyTimerGrant(
    input: ResumeLaneCompetitionInput,
    pending: LaneInterruptionRecord,
    assertStillJoined?: () => void,
  ): Promise<LaneInterruptionRecord> {
    const assertPending = () => {
      assertStillJoined?.();
      this.assertCurrent(pending);
    };

    let competition = await this.requireActiveCompetition(input.competitionId);
    assertPending();
    if (
      input.unlimitedSightingShots &&
      competition.phase === 'ACTIVE' &&
      competition.seriesShotCount === 0 &&
      isAthleteTargetSwitchSeries(competition.currentStageConfig, competition.currentSeriesConfig)
    ) {
      competition = competition.resetAthleteTargetToSighting({
        competitionId: competition.id,
        stageIndex: competition.currentStageIndex,
        seriesIndex: competition.currentSeriesIndex,
      });
      await this.competitionRepository.save(competition);
    }
    const mode = await this.resumedMode(competition, pending);
    assertPending();
    await this.commandBus.execute(SwitchModeToken, { sessionId: competition.sessionId, preserveSeries: true, mode });
    assertPending();
    await this.timerService.resumeAt(
      input.competitionId,
      input.timerStartAt.toISOString(),
      input.authorizedRemainingSeconds,
      assertPending,
    );
    const afterResume = await this.competitionRepository.findById(input.competitionId);
    if (!afterResume || !afterResume.canUpdateTimer() || afterResume.timer.isExpired) {
      if (this.isCurrent(pending)) this.repository.delete(input.competitionId);
      throw new Error('The authorized Lane timer expired before the resume operation completed');
    }

    assertPending();
    const applied = pending.applyResume();
    this.repository.save(applied);
    this.emit(applied);
    return applied;
  }

  async resumeMatch(input: ResumeLaneMatchInput, assertStillAllowed?: () => void): Promise<LaneInterruptionRecord> {
    const current = this.requireMatching(input.competitionId, input.interruptionId);
    if (current.restartHold) throw new Error('Apply an official Lane pause before resuming the saved run');
    const pending = this.pendingMatchResult(current, assertStillAllowed);
    if (pending) return pending;
    if (current.status === 'RUNNING_MATCH') return current;
    if (current.status !== 'SIGHTING') throw new Error('MATCH fire can only resume after authorized sighting shots');

    const applied = current.resumeMatch();
    const result = this.switchToMatch(current, applied, assertStillAllowed);
    this.matchResumes.set(input.competitionId, { sighting: current, match: applied, result });
    try {
      return await result;
    } finally {
      if (this.matchResumes.get(input.competitionId)?.result === result) this.matchResumes.delete(input.competitionId);
    }
  }

  /** A visible RUNNING_MATCH may still roll back if the in-flight mode switch fails. */
  private pendingMatchResult(current: LaneInterruptionRecord, assertStillAllowed?: () => void) {
    const pending = this.matchResumes.get(current.competitionId);
    if (!pending || (!isDeepStrictEqual(current, pending.sighting) && !isDeepStrictEqual(current, pending.match)))
      return;
    return this.confirmResume(pending.result, assertStillAllowed);
  }

  private async confirmResume(operation: Promise<LaneInterruptionRecord>, assertStillAllowed?: () => void) {
    const result = await operation;
    assertStillAllowed?.();
    this.assertCurrent(result);
    return result;
  }

  private async switchToMatch(
    current: LaneInterruptionRecord,
    applied: LaneInterruptionRecord,
    assertStillAllowed?: () => void,
  ): Promise<LaneInterruptionRecord> {
    const competition = await this.requireActiveCompetition(current.competitionId);
    assertStillAllowed?.();
    this.assertCurrent(current);
    const mode = await this.resumedMode(competition, applied);
    assertStillAllowed?.();
    this.assertCurrent(current);
    // ModeSwitched subscribers refresh from this record before execute returns.
    this.repository.save(applied);
    try {
      await this.commandBus.execute(SwitchModeToken, { sessionId: competition.sessionId, mode, preserveSeries: true });
    } catch (error) {
      // A completed series or a subsequent pause supersedes this transition.
      if (this.isCurrent(applied)) this.repository.save(current);
      throw error;
    }
    this.assertCurrent(applied);
    this.emit(applied);
    return applied;
  }

  /** Stop the saved ordinary clock; an open official case keeps its identity. */
  async holdAfterRestart(
    competition: CompetitionState,
    remainingSeconds: number,
    verified: boolean,
    clockContinuityLost = false,
  ): Promise<void> {
    const current = this.repository.findByCompetitionId(competition.id);
    const openCase = isInterruptionStopped(current?.status);
    const captured = current?.status === 'PAUSED' ? current.capturedRemainingSeconds : remainingSeconds;
    const record = LaneInterruptionRecord.create({
      competitionId: competition.id,
      interruptionId: openCase ? current.interruptionId : crypto.randomUUID(),
      status: 'PAUSED',
      pausedAt: openCase ? current.pausedAt : new Date(),
      capturedAt: current?.status === 'PAUSED' ? current.capturedAt : new Date(),
      capturedRemainingSeconds: captured,
      capturedTotalSeconds:
        current?.status === 'PAUSED' ? current.capturedTotalSeconds : competition.timer.totalSeconds,
      restartHold: clockContinuityLost || (openCase ? current.restartHold : true),
      clockContinuityLost: clockContinuityLost || (current?.clockContinuityLost ?? false),
      remainingTimeVerified: clockContinuityLost
        ? false
        : current?.status === 'PAUSED'
          ? current.remainingTimeVerified
          : verified,
    });
    // Save the hold before the timer snapshot, so an interrupted write cannot restart the clock.
    this.repository.save(record);
    this.timerService.stop();
    if (competition.canUpdateTimer()) {
      await this.competitionRepository.save(competition.replaceTimer(captured, record.capturedTotalSeconds));
    }
    if (!verified && !openCase) {
      // The official receives a capture, never an automatically awarded duration.
      getLogger().warn(
        'Saved clock deadline unavailable; the captured remaining time requires official verification',
        'domain',
      );
    }
    this.emit(record);
  }

  /** Re-emit the existing stop after timed recovery restoration, using its normal cancellation binding. */
  restoreTimedPause(competitionId: string): void {
    const current = this.repository.findByCompetitionId(competitionId);
    if (!current || !isInterruptionStopped(current.status)) return;
    const paused = LaneInterruptionRecord.create({
      ...current,
      status: 'PAUSED',
      resumeAt: undefined,
      authorizedRemainingSeconds: undefined,
      unlimitedSightingShots: undefined,
    });
    this.repository.save(paused);
    this.emit(paused);
  }

  get(competitionId: string): LaneInterruptionRecord | null {
    return this.repository.findByCompetitionId(competitionId);
  }

  clear(competitionId: string): void {
    this.repository.delete(competitionId);
  }

  private async resumedMode(competition: CompetitionState, interruption: LaneInterruptionRecord): Promise<Mode> {
    const session = await this.sessionRepository.findById(competition.sessionId);
    if (!session) throw ErrorCatalog.createError('SESSION_NOT_FOUND');
    return Mode.fromValue(resolveCompetitionTargetMode(competition, session.allShots, interruption).effective);
  }

  /** Storage rehydrates records, and two grants may share an ID and a millisecond. Compare the whole grant. */
  private isCurrent(expected: LaneInterruptionRecord): boolean {
    return isDeepStrictEqual(this.get(expected.competitionId), expected);
  }

  private assertCurrent(expected: LaneInterruptionRecord): void {
    if (!this.isCurrent(expected))
      throw codedError('LANE_TIMER_RUN_BLOCKED', 'Lane interruption changed during resume');
  }

  private requireMatching(competitionId: string, interruptionId: string): LaneInterruptionRecord {
    const current = this.repository.findByCompetitionId(competitionId);
    if (!current) throw new Error(`No interruption is recorded for competition ${competitionId}`);
    if (current.interruptionId !== interruptionId) {
      throw new Error(`Interruption ${interruptionId} does not match the Lane record ${current.interruptionId}`);
    }
    return current;
  }

  private async requireActiveCompetition(competitionId: string) {
    const competition = await this.competitionRepository.findById(competitionId);
    if (!competition) throw new Error(`Competition not found: ${competitionId}`);
    if (!competition.canUpdateTimer()) throw new Error(`Competition ${competitionId} is not active`);
    return competition;
  }

  private emit(record: LaneInterruptionRecord): void {
    this.eventBus.emit({
      type: 'CompetitionInterruptionChanged',
      timestamp: Date.now(),
      aggregateId: record.competitionId,
      interruptionId: record.interruptionId,
      status: record.status,
      remainingSeconds: record.authorizedRemainingSeconds ?? record.capturedRemainingSeconds,
      unlimitedSightingShots: record.unlimitedSightingShots === true,
      remainingTimeVerified: record.remainingTimeVerified,
    });
  }
}
