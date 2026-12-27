// SPDX-License-Identifier: Apache-2.0
import { emitPhaseChanged } from '@/main/modules/competition/application/emitPhaseChanged';
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { CompetitionClockSample, ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import { laneClockEpoch } from '@/main/shared-infra/clockEpoch';
import { codedError } from '@/main/shared-infra/errors/codedError';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';
import { timeoutDelay } from '@/main/shared-infra/timeoutDelay';

export interface SavedLaneClock {
  clockEpoch?: string;
  sampledMonotonicNs?: string;
  competitionId: string;
  expiresAtMs: number;
  totalSeconds: number;
  stageTimerIndex: number | null;
}

/** Ticks once per second with drift correction. Remaining time is kept in memory and persisted on expiry. */
export class LaneTimerService implements ICompetitionTimer {
  private static readonly CLOCK_KEY = 'competitionClock';
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private cancelStartWait: (() => void) | null = null;
  private expiresAtMs: number = 0;
  private competitionId: string | null = null;
  private stageTimerIndex: number | null = null;
  private remainingSeconds: number = 0;
  private totalSeconds: number = 0;
  private startGeneration: number = 0;
  private expiringGeneration: number | null = null;
  private stoppedSample: (CompetitionClockSample & { competitionId: string }) | null = null;

  constructor(
    private readonly competitionRepository: ICompetitionRepository,
    private readonly eventBus: IEventBus,
    private readonly storage: Pick<ILocalStorage, 'get' | 'set' | 'delete'>,
    private readonly isRunPermitted: () => boolean = () => true,
  ) {}

  /**
   * Starts the timer
   *
   * @param competitionId - Target competition ID
   * @param remainingSeconds - Remaining seconds
   * @param totalSeconds - Total duration of the timer in seconds
   */
  start(
    competitionId: string,
    remainingSeconds: number,
    totalSeconds: number,
    stageTimerIndex: number | null = null,
  ): void {
    this.startUntil(competitionId, Date.now() + remainingSeconds * 1000, totalSeconds, stageTimerIndex);
  }

  /** Ownership comes from the actual clock start, including absolute resume commands. */
  isStageTimerRunning(competitionId: string, stageIndex: number): boolean {
    return this.competitionId === competitionId && this.stageTimerIndex === stageIndex && this.intervalId !== null;
  }

  private startUntil(
    competitionId: string,
    expiresAtMs: number,
    totalSeconds: number,
    stageTimerIndex: number | null,
  ): void {
    this.stop();
    this.assertRunPermitted();
    this.storage.set(LaneTimerService.CLOCK_KEY, {
      clockEpoch: laneClockEpoch,
      sampledMonotonicNs: process.hrtime.bigint().toString(),
      competitionId,
      expiresAtMs,
      totalSeconds,
      stageTimerIndex,
    });
    this.competitionId = competitionId;
    this.stageTimerIndex = stageTimerIndex;
    this.expiresAtMs = expiresAtMs;
    this.remainingSeconds = this.remainingAt(Date.now());
    this.totalSeconds = totalSeconds;

    this.intervalId = setInterval(() => {
      void this.processTick();
    }, 1000);
    // Synchronous listeners can sample, stop or replace this clock on the first tick.
    this.emitTick();
  }

  /**
   * Starts the timer at an absolute time
   *
   * Starts the timer with remaining time calculated by subtracting elapsed time
   * from the absolute start time received via MQTT.
   * If the full duration has already elapsed, immediately processes expiry.
   *
   * @param competitionId - Target competition ID
   * @param absoluteTime - Start time in ISO 8601 format
   * @param durationSeconds - Total duration of the timer in seconds
   */
  async startAt(
    competitionId: string,
    absoluteTime: string,
    durationSeconds: number,
    assertStartAllowed?: () => void,
  ): Promise<void> {
    await this.startAbsolute(competitionId, timerStartTime(absoluteTime), durationSeconds, 'start', assertStartAllowed);
  }

  private async startAbsolute(
    competitionId: string,
    startMs: number,
    durationSeconds: number,
    operation: 'start' | 'resume',
    assertStartAllowed?: () => void,
  ): Promise<void> {
    assertStartAllowed?.();
    let delayMs = timeoutDelay(startMs, Date.now());
    this.stop();
    this.assertRunPermitted();

    const generation = this.startGeneration;
    const proceed = () => {
      // Only the pending start belongs to the command. Never stop a later clock on cancellation.
      assertStartAllowed?.();
      if (generation !== this.startGeneration) {
        // An interruption may only be marked as resumed when its own start was not cancelled.
        if (operation === 'resume')
          throw codedError('LANE_TIMER_RUN_BLOCKED', 'The scheduled timer resume was cancelled');
        return false;
      }
      this.assertRunPermitted();
      return true;
    };
    while (delayMs > 0) {
      await this.waitForStart(delayMs);
      if (!proceed()) return;
      delayMs = timeoutDelay(startMs, Date.now());
    }

    const elapsedSeconds = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
    const remainingSeconds = durationSeconds - elapsedSeconds;

    if (remainingSeconds <= 0) {
      // Already expired: execute expiry immediately (expire directly without delegating to processTick)
      try {
        await this.persistExpiry(competitionId, {
          proceed,
          tickSeconds: durationSeconds,
          sampleGeneration: generation,
        });
      } catch (error) {
        if (isTimerRunBlockedError(error)) throw error;
        getLogger().error(
          'Failed to expire timer in startAt',
          'domain',
          error instanceof Error ? { error: error.stack } : { error: String(error) },
        );
        throw error;
      }
      return;
    }

    // Update CompetitionState for the elapsed time before starting the normal timer
    try {
      const state = await this.competitionRepository.findById(competitionId);
      if (!proceed()) return;
      if (!state || !state.canUpdateTimer()) return;

      if (elapsedSeconds > 0) {
        const updated = state.replaceTimer(remainingSeconds, durationSeconds);
        await this.competitionRepository.save(updated);
        if (!proceed()) return;
      }

      this.startUntil(
        competitionId,
        startMs + durationSeconds * 1000,
        durationSeconds,
        state.currentStageConfig.scored && state.usesStageTimer ? state.currentStageIndex : null,
      );
      if (this.remainingSeconds === 0) await this.processTick();
    } catch (error) {
      if (isTimerRunBlockedError(error)) throw error;
      getLogger().error(
        'Failed to adjust timer for startAt',
        'domain',
        error instanceof Error ? { error: error.stack } : { error: String(error) },
      );
      // Director must not acknowledge a start or release a pending interruption without an armed clock.
      throw error;
    }
  }

  /** Read-only sample of the actual in-memory clock; persisted timer values may be stale. */
  sample(competitionId: string): CompetitionClockSample | null {
    if (this.competitionId !== competitionId || this.intervalId === null) {
      return this.stoppedSample?.competitionId === competitionId ? this.stoppedSample : null;
    }
    // A stable sample until the next timer tick avoids new spectator revisions
    // on each read while preserving the exact authoritative expiration anchor.
    const remainingMs = this.remainingSeconds * 1000;
    const sampledAt = this.expiresAtMs - remainingMs;
    return { running: true, remainingMs, sampledAt, generation: this.startGeneration };
  }

  /** A discontinuous wall clock cannot refine the last observed tick. */
  stopOnClockChange(): { competitionId: string; remainingSeconds: number } | null {
    const lastTick =
      this.competitionId === null
        ? null
        : { competitionId: this.competitionId, remainingSeconds: this.remainingSeconds };
    this.stop(true);
    return lastTick;
  }

  /** Stops the timer and retains its actual remaining time. */
  stop(useLastTick = false): void {
    if (this.competitionId !== null && this.intervalId !== null) {
      const sampledAt = Date.now();
      this.stoppedSample = {
        competitionId: this.competitionId,
        running: false,
        remainingMs: useLastTick
          ? this.remainingSeconds * 1000
          : Math.max(0, Math.min(this.remainingSeconds * 1000, this.expiresAtMs - sampledAt)),
        sampledAt,
        generation: this.startGeneration,
      };
    }
    this.clearTimers();
    this.competitionId = null;
    this.stageTimerIndex = null;
    this.expiresAtMs = 0;
    this.remainingSeconds = 0;
    this.totalSeconds = 0;
    // The recovery record must be durable before discarding the previous deadline.
    if (!useLastTick) this.storage.delete(LaneTimerService.CLOCK_KEY);
  }

  /** Stops the in-memory countdown interval on shutdown without discarding the saved deadline. */
  dispose(): void {
    this.clearTimers();
  }

  private waitForStart(delayMs: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const wake = () => {
        this.cancelStartWait = null;
        resolve();
      };
      const timer = setTimeout(wake, delayMs);
      this.cancelStartWait = () => {
        clearTimeout(timer);
        wake();
      };
    });
  }

  private clearTimers(): void {
    this.startGeneration += 1;
    this.cancelStartWait?.();
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /** The aggregate owns eligibility; a saved deadline never makes a finished clock runnable. */
  savedClock(state: CompetitionState | null): SavedLaneClock | null {
    const clock = this.storage.get<SavedLaneClock>(LaneTimerService.CLOCK_KEY);
    if (!clock) return null;
    if (
      !state ||
      clock.competitionId !== state.id ||
      !state.canUpdateTimer() ||
      state.timer.totalSeconds <= 0 ||
      state.timer.isExpired ||
      clock.stageTimerIndex !==
        (state.currentStageConfig.scored && state.usesStageTimer ? state.currentStageIndex : null)
    ) {
      this.storage.delete(LaneTimerService.CLOCK_KEY);
      return null;
    }
    if (!Number.isFinite(clock.expiresAtMs) || !Number.isInteger(clock.totalSeconds) || clock.totalSeconds <= 0) {
      throw new Error('The saved competition clock is invalid');
    }
    return clock;
  }

  /** Re-arm the original deadline without subtracting elapsed time from a stale snapshot. */
  async restore(clock: SavedLaneClock): Promise<void> {
    this.startUntil(clock.competitionId, clock.expiresAtMs, clock.totalSeconds, clock.stageTimerIndex);
    if (this.remainingSeconds === 0) await this.processTick();
  }

  /**
   * Freezes and persists the exact in-memory countdown for a Lane-specific interruption.
   */
  async pause(competitionId: string): Promise<{ remainingSeconds: number; totalSeconds: number }> {
    const readGeneration = this.startGeneration;
    const state = await this.competitionRepository.findById(competitionId);
    if (readGeneration !== this.startGeneration) throw new Error('Competition timer changed while pausing');
    if (!state || !state.canUpdateTimer()) throw new Error(`Competition ${competitionId} is not active`);

    let remainingSeconds = state.timer.remainingSeconds;
    let totalSeconds = state.timer.totalSeconds;
    if (this.competitionId === competitionId) {
      remainingSeconds = Math.min(this.remainingSeconds, this.remainingAt(Date.now()));
      totalSeconds = this.totalSeconds;
    }

    // Stop before persistence so a delayed or failed save cannot let the old
    // countdown expire or continue firing timer events during an interruption.
    this.stop();
    const pauseGeneration = this.startGeneration;
    await this.competitionRepository.save(state.replaceTimer(remainingSeconds, totalSeconds));
    if (pauseGeneration !== this.startGeneration) throw new Error('Competition timer changed while pausing');
    this.eventBus.emit({
      type: 'TimerTick',
      timestamp: Date.now(),
      aggregateId: competitionId,
      remainingSeconds,
      totalSeconds,
      formattedRemaining: this.formatRemaining(remainingSeconds),
    });
    return { remainingSeconds, totalSeconds };
  }

  /** Persists an authorized timer value and starts it at the supplied absolute time. */
  async resumeAt(
    competitionId: string,
    absoluteTime: string,
    durationSeconds: number,
    assertStartAllowed?: () => void,
  ): Promise<void> {
    assertStartAllowed?.();
    this.assertRunPermitted();
    const startMs = timerStartTime(absoluteTime);
    const state = await this.competitionRepository.findById(competitionId);
    assertStartAllowed?.();
    this.assertRunPermitted();
    if (!state || !state.canUpdateTimer()) throw new Error(`Competition ${competitionId} is not active`);
    await this.competitionRepository.save(state.replaceTimer(durationSeconds, durationSeconds));
    assertStartAllowed?.();
    this.assertRunPermitted();
    await this.startAbsolute(competitionId, startMs, durationSeconds, 'resume', assertStartAllowed);
  }

  /** Applies a Director timer-expired command immediately and idempotently. */
  async expire(competitionId: string): Promise<void> {
    this.stop();
    const generation = this.startGeneration;
    this.assertRunPermitted();
    // Unlike the clock's own expiry, a newer clock start does not abandon this one.
    await this.persistExpiry(competitionId, {
      proceed: () => {
        this.assertRunPermitted();
        return true;
      },
      sampleGeneration: generation,
    });
  }

  /**
   * Counts the persisted timer down, saves the SERIES_COMPLETE expiry and
   * announces TimerExpired and PhaseChanged. `proceed` runs after each
   * repository call and abandons the expiry when it returns false; it may
   * also throw.
   */
  private async persistExpiry(
    competitionId: string,
    path: {
      proceed: () => boolean;
      /** Seconds to count down; the persisted remaining time by default. */
      tickSeconds?: number;
      /** Records the stopped sample for this clock generation once the expiry is saved. */
      sampleGeneration?: number;
      /** Stops the ticking clock when the competition cannot expire and after the expiry. */
      stopClock?: boolean;
    },
  ): Promise<void> {
    const state = await this.competitionRepository.findById(competitionId);
    if (!path.proceed()) return;
    if (!state || !state.canUpdateTimer() || (state.phase === 'SERIES_COMPLETE' && state.timer.isExpired)) {
      if (path.stopClock) this.stop();
      return;
    }

    const updated = state.tickTimerBy(path.tickSeconds ?? state.timer.remainingSeconds);
    await this.competitionRepository.save(updated);
    if (!path.proceed()) return;

    const expired = updated.expireTimer();
    await this.competitionRepository.save(expired);
    if (!path.proceed()) return;
    if (path.sampleGeneration !== undefined) this.sampleExpiry(competitionId, path.sampleGeneration);

    const generation = this.startGeneration;
    this.eventBus.emit({
      type: 'TimerExpired',
      timestamp: Date.now(),
      aggregateId: expired.id,
      stageIndex: expired.currentStageIndex,
    });
    emitPhaseChanged(this.eventBus, expired, state.phase);
    if (path.stopClock && generation === this.startGeneration) this.stop();
  }

  private sampleExpiry(competitionId: string, generation: number): void {
    if (generation !== this.startGeneration) return;
    this.stoppedSample = { competitionId, running: false, remainingMs: 0, sampledAt: Date.now(), generation };
  }

  /** Notifies the renderer with the current in-memory timer state. */
  private emitTick(): void {
    if (!this.competitionId) return;
    this.eventBus.emit({
      type: 'TimerTick',
      timestamp: Date.now(),
      aggregateId: this.competitionId,
      remainingSeconds: this.remainingSeconds,
      totalSeconds: this.totalSeconds,
      formattedRemaining: this.formatRemaining(this.remainingSeconds),
    });
  }

  /**
   * Processes one tick
   *
   * Derives remaining seconds from the deadline without rounding each callback's elapsed time.
   * For normal ticks, decrements in-memory remainingSeconds and emits only a TimerTick event.
   * Persists to the repository only on expiry.
   */
  async processTick(): Promise<void> {
    if (!this.competitionId) return;
    if (!this.isRunPermitted()) {
      if (this.competitionId !== null) this.stop();
      return;
    }
    const competitionId = this.competitionId;
    const generation = this.startGeneration;
    if (this.expiringGeneration === generation) return;

    const remainingSeconds = this.remainingAt(Date.now());
    // Retain subsecond time across callbacks and do not increase the displayed
    // countdown after a wall-clock rollback. Only a new start authorizes more time.
    if (remainingSeconds >= this.remainingSeconds && this.remainingSeconds > 0) return;
    this.remainingSeconds = Math.min(this.remainingSeconds, remainingSeconds);

    if (this.remainingSeconds > 0) {
      this.emitTick();
      return;
    }

    // Ticks can overlap while persistence is pending. Only this generation owns its expiry.
    this.expiringGeneration = generation;
    try {
      this.emitTick();
      if (generation !== this.startGeneration) return;
      await this.persistExpiry(competitionId, {
        proceed: () => {
          if (generation !== this.startGeneration) return false;
          if (!this.isRunPermitted()) {
            this.stop();
            return false;
          }
          return true;
        },
        stopClock: true,
      });
    } catch (error) {
      getLogger().error(
        'Timer expiry failed',
        'domain',
        error instanceof Error ? { error: error.stack } : { error: String(error) },
      );
    } finally {
      // A failed save must allow another attempt on the next tick.
      if (this.expiringGeneration === generation) this.expiringGeneration = null;
    }
  }

  /**
   * Formats remaining seconds into "MM:SS" format
   */
  private formatRemaining(seconds: number): string {
    const clamped = Math.max(0, seconds);
    const min = Math.floor(clamped / 60);
    const sec = clamped % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  private remainingAt(nowMs: number): number {
    return Math.max(0, Math.ceil((this.expiresAtMs - nowMs) / 1000));
  }

  private assertRunPermitted(): void {
    if (this.isRunPermitted()) return;
    this.stop();
    throw codedError('LANE_TIMER_RUN_BLOCKED', 'Competition timer operation is blocked by the Lane execution gate');
  }
}

function timerStartTime(absoluteTime: string): number {
  const startMs = Date.parse(absoluteTime);
  if (!Number.isFinite(startMs)) throw new Error('Invalid timer deadline');
  return startMs;
}

function isTimerRunBlockedError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'LANE_TIMER_RUN_BLOCKED' || code === 'MQTT_NOT_IN_COMPETITION' || code === 'MQTT_LANE_INTERRUPTED';
}
