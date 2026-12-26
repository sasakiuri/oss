// SPDX-License-Identifier: Apache-2.0

import type { CompetitionRound, TimedTargetProgram } from '@sasakiuri/saika-rules';

import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import type { Shot } from '@/main/modules/session/domain/Shot';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import { isAthleteTargetSwitchSeries, type ReportedShotMode } from './CompetitionShotModePolicy';
import { resolveCompetitionTargetMode } from './CompetitionTargetModePolicy';
import type { RoundConfig, SeriesDefinition, StageDefinition } from './CompetitionTypeDefinition';
import type { Phase } from './Phase';
import { Timer } from './Timer';

interface CompetitionStateProps {
  readonly id: string;
  readonly sessionId: string;
  readonly config: RoundConfig;
  readonly phase: Phase;
  readonly currentStageIndex: number;
  readonly currentSeriesIndex: number;
  readonly seriesShotCount: number;
  /** Absent or null means the athlete has made no Lane selection in this series. */
  readonly athleteTargetMode?: ReportedShotMode | null;
  readonly timer: Timer;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
}

/** The round names `competitionTypeFromRulePack` gives each round. */
const ROUND_BY_NAME: ReadonlyMap<string, CompetitionRound> = new Map([
  ['Elimination', 'ELIMINATION'],
  ['Qualification', 'QUALIFICATION'],
  ['Final', 'FINAL'],
]);

/** Immutable competition state. Transitions return a new instance. */
export class CompetitionState {
  readonly id: string;
  readonly sessionId: string;
  readonly config: RoundConfig;
  readonly phase: Phase;
  readonly currentStageIndex: number;
  readonly currentSeriesIndex: number;
  readonly seriesShotCount: number;
  /** Absent or null means the athlete has made no Lane selection in this series. */
  readonly athleteTargetMode?: ReportedShotMode | null;
  readonly timer: Timer;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;

  private constructor(props: CompetitionStateProps) {
    this.id = props.id;
    this.sessionId = props.sessionId;
    this.config = props.config;
    this.phase = props.phase;
    this.currentStageIndex = props.currentStageIndex;
    this.currentSeriesIndex = props.currentSeriesIndex;
    this.seriesShotCount = props.seriesShotCount;
    this.athleteTargetMode = props.athleteTargetMode;
    this.timer = props.timer;
    this.startedAt = props.startedAt;
    this.finishedAt = props.finishedAt;

    Object.freeze(this);
  }

  private with(overrides: Partial<CompetitionStateProps>): CompetitionState {
    return new CompetitionState({
      id: this.id,
      sessionId: this.sessionId,
      config: this.config,
      phase: this.phase,
      currentStageIndex: this.currentStageIndex,
      currentSeriesIndex: this.currentSeriesIndex,
      seriesShotCount: this.seriesShotCount,
      timer: this.timer,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      // Every transition clears the series selection unless explicitly retained.
      athleteTargetMode: undefined,
      ...overrides,
    });
  }

  /** The timer stopped with no time left; an already expired timer is kept, so no time is subtracted twice. */
  private expiredTimer(): Timer {
    return this.timer.isExpired ? this.timer : this.timer.tickBy(this.timer.remainingSeconds);
  }

  // ── Computed getters ──

  get currentStageConfig(): StageDefinition {
    return this.config.stages[this.currentStageIndex]!;
  }

  get currentSeriesConfig(): SeriesDefinition {
    return this.currentStageConfig.series[this.currentSeriesIndex]!;
  }

  /** The round this competition runs; built-in types and earlier saves name it only in `config.name`. */
  get round(): CompetitionRound | undefined {
    return this.config.round ?? ROUND_BY_NAME.get(this.config.name);
  }

  isQualification(): boolean {
    return this.round === 'QUALIFICATION';
  }

  isFinal(): boolean {
    return this.round === 'FINAL';
  }

  /** The current stage's target face, else the round default. */
  get effectiveTargetProfileId(): string | undefined {
    return this.currentStageConfig.targetProfileId ?? this.config.targetProfileId;
  }

  /** The current stage's scoring gauge, else the round default. */
  get effectiveScoringGaugeProfileId(): string | undefined {
    return this.currentStageConfig.scoringGaugeProfileId ?? this.config.scoringGaugeProfileId;
  }

  /** The persisted timed-target program with this id, if the round has one. */
  timedTargetProgram(programId: string | undefined): TimedTargetProgram | undefined {
    return this.config.timedTarget?.programs.find((program) => program.id === programId);
  }

  /**
   * Orders the current position against `stageIndex:seriesIndex`: negative when
   * the competition is before it, zero at it and positive after it.
   */
  comparePosition(stageIndex: number, seriesIndex: number): number {
    if (this.currentStageIndex !== stageIndex) return this.currentStageIndex - stageIndex;
    return this.currentSeriesIndex - seriesIndex;
  }

  /**
   * The position after the existing series `stageIndex:seriesIndex`: the next series of its stage, else the first
   * series of the next stage, else null after the last series of the round.
   */
  nextPosition(stageIndex: number, seriesIndex: number): { stageIndex: number; seriesIndex: number } | null {
    const stage = this.config.stages[stageIndex]!;
    if (seriesIndex + 1 < stage.series.length) return { stageIndex, seriesIndex: seriesIndex + 1 };
    if (stageIndex + 1 < this.config.stages.length) return { stageIndex: stageIndex + 1, seriesIndex: 0 };
    return null;
  }

  /** The index of the round's first scored (match) stage, or -1 when no stage is scored. */
  firstScoredStageIndex(): number {
    return this.config.stages.findIndex((stage) => stage.scored);
  }

  /** The competition is in a stage before the first scored stage. */
  isSightingStage(): boolean {
    return this.currentStageIndex < this.firstScoredStageIndex();
  }

  /** A stage clock spans the series whose own timers do not override it. */
  get usesStageTimer(): boolean {
    const series = this.currentSeriesConfig;
    return Boolean(this.currentStageConfig.timer && !series.timer && !series.shotTimer && !series.timedTargetProgramId);
  }

  /** Timer controls also apply while a shared stage clock runs between series. */
  canUpdateTimer(): boolean {
    return (
      this.phase === 'ACTIVE' ||
      (this.currentStageConfig.scored &&
        this.usesStageTimer &&
        (this.phase === 'SERIES_COMPLETE' || this.phase === 'SERIES_ENTERED'))
    );
  }

  // ── State transitions ──

  /**
   * Starts the first stage (IDLE → ACTIVE)
   *
   * Starts with the timer of the first stage.
   */
  startStage(): CompetitionState {
    this.assertNotFinished();
    if (this.phase !== 'IDLE') {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot start stage from phase: ${this.phase}`,
      });
    }

    return this.with({
      phase: 'ACTIVE',
      currentStageIndex: 0,
      currentSeriesIndex: 0,
      seriesShotCount: 0,
      timer: stageStartTimer(this.config.stages[0]!),
      startedAt: Date.now(),
    });
  }

  /**
   * Restarts the current unscored stage (ACTIVE[unscored] → ACTIVE)
   *
   * Resets seriesShotCount and recreates the timer.
   * Can only be called when in ACTIVE state for an unscored stage (scored === false).
   */
  restartStage(): CompetitionState {
    this.assertNotFinished();
    if (this.phase !== 'ACTIVE' || this.currentStageConfig.scored !== false) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot restart stage from phase: ${this.phase}, scored: ${this.currentStageConfig.scored}`,
      });
    }

    return this.with({
      phase: 'ACTIVE',
      currentSeriesIndex: 0,
      seriesShotCount: 0,
      timer: stageStartTimer(this.config.stages[this.currentStageIndex]!),
    });
  }

  /**
   * Ends the current unscored stage (ACTIVE[unscored] → SERIES_COMPLETE)
   *
   * Can only be called when in ACTIVE state for an unscored stage (scored === false).
   * Expires the timer and transitions to SERIES_COMPLETE.
   */
  endStage(): CompetitionState {
    this.assertNotFinished();
    if (this.phase !== 'ACTIVE' || this.currentStageConfig.scored !== false) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot end stage from phase: ${this.phase}, scored: ${this.currentStageConfig.scored}`,
      });
    }

    return this.with({ phase: 'SERIES_COMPLETE', timer: this.expiredTimer() });
  }

  /**
   * Starts the next series (SERIES_COMPLETE/SERIES_ENTERED/STAGE_ENTERED → ACTIVE)
   *
   * Starts with the appropriate timer configured.
   */
  startNextSeries(): CompetitionState {
    this.assertNotFinished();
    if (this.phase !== 'SERIES_COMPLETE' && this.phase !== 'SERIES_ENTERED' && this.phase !== 'STAGE_ENTERED') {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot start next series from phase: ${this.phase}`,
      });
    }

    const stageConfig = this.currentStageConfig;
    const seriesConfig = stageConfig.series[this.currentSeriesIndex];
    if (
      this.phase !== 'STAGE_ENTERED' &&
      this.currentStageConfig.scored &&
      this.usesStageTimer &&
      this.timer.isExpired
    ) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', { detail: 'The stage time has expired' });
    }

    // Use series/stage timer when configured. A timed-target series is driven
    // by its independent absolute schedule and must not inherit an expired
    // preparation timer.
    let timer: Timer;
    if (seriesConfig?.timer) {
      timer = Timer.create(seriesConfig.timer.durationSeconds);
    } else if (seriesConfig?.timedTargetProgramId) {
      timer = Timer.create(0);
    } else if (seriesConfig?.shotTimer) {
      timer = Timer.create(seriesConfig.shotTimer.durationSeconds);
    } else if (this.phase === 'STAGE_ENTERED' && stageConfig.timer) {
      timer = Timer.create(stageConfig.timer.durationSeconds);
    } else {
      timer = this.timer;
    }

    return this.with({
      phase: 'ACTIVE',
      seriesShotCount: 0,
      timer,
    });
  }

  /**
   * Records a shot in the series (ACTIVE → ACTIVE | SERIES_COMPLETE)
   *
   * Automatically transitions to SERIES_COMPLETE when maxShots is reached.
   */
  recordShotInSeries(): CompetitionState {
    this.assertNotFinished();
    if (this.phase !== 'ACTIVE') {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot record shot in phase: ${this.phase}`,
      });
    }

    if (this.currentSeriesConfig.purpose === 'POSITION_CHANGE_AND_SIGHTING') {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: 'Cannot record a Match shot during POSITION_CHANGE_AND_SIGHTING',
      });
    }

    const newShotCount = this.seriesShotCount + 1;
    const maxShots = this.currentSeriesConfig.maxShots;

    // Timed-target completion is defined by the closing edge of its last EST
    // recording window, not by arrival order of the fifth shot.
    if (this.currentSeriesConfig.timedTargetProgramId) {
      return this.with({ seriesShotCount: newShotCount });
    }

    // If maxShots > 0 and the limit is reached, complete the series
    if (maxShots > 0 && newShotCount >= maxShots) {
      const nextSeriesIndex = this.currentSeriesIndex + 1;
      if (
        this.currentStageConfig.seriesTransition === 'AUTOMATIC' &&
        nextSeriesIndex < this.currentStageConfig.series.length
      ) {
        return this.with({
          currentSeriesIndex: nextSeriesIndex,
          seriesShotCount: 0,
        });
      }
      return this.with({
        phase: 'SERIES_COMPLETE',
        seriesShotCount: newShotCount,
      });
    }

    return this.with({
      seriesShotCount: newShotCount,
    });
  }

  /** Completes the current series only when its authoritative timed program closes. */
  completeTimedTargetSeries(programId: string): CompetitionState {
    this.assertNotFinished();
    if (this.phase !== 'ACTIVE' || this.currentSeriesConfig.timedTargetProgramId !== programId) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot complete timed target program ${programId} from ${this.phase} at ${this.currentStageIndex}:${this.currentSeriesIndex}`,
      });
    }
    return this.with({ phase: 'SERIES_COMPLETE', timer: Timer.create(0) });
  }

  /**
   * Applies an already-authorized Qualification recovery result.
   *
   * Scoring evidence is persisted by the recovery boundary. This transition
   * only reconciles the competition state machine after that durable write.
   */
  applyQualificationRecovery(input: {
    programId: string;
    treatment: 'ANNUL_AND_REPEAT' | 'COMPLETE_REMAINING_SHOTS';
    expectedRecordedShots: number;
    authorizedShots: number;
  }): CompetitionState {
    this.assertQualificationRecoverySeries(input.programId, 'apply Qualification recovery');

    const maxShots = this.currentSeriesConfig.maxShots;
    const creditedSeriesShots =
      input.treatment === 'ANNUL_AND_REPEAT'
        ? input.authorizedShots
        : input.expectedRecordedShots + input.authorizedShots;
    if (creditedSeriesShots !== maxShots) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Qualification recovery credits ${creditedSeriesShots} shot(s), but this series requires ${maxShots}`,
      });
    }
    if (this.seriesShotCount === maxShots && this.phase === 'SERIES_COMPLETE') return this;
    if (this.seriesShotCount !== input.expectedRecordedShots) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Qualification recovery expected ${input.expectedRecordedShots} recorded shot(s), but the Lane has ${this.seriesShotCount}`,
      });
    }

    return this.with({
      phase: 'SERIES_COMPLETE',
      seriesShotCount: maxShots,
      timer: Timer.create(0),
    });
  }

  /** Settles a full recorded Qualification series without entering the firing or scoring paths. */
  keepRecordedQualificationSeries(input: { programId: string; expectedRecordedShots: number }): CompetitionState {
    this.assertQualificationRecoverySeries(input.programId, 'retain Qualification series');
    const maxShots = this.currentSeriesConfig.maxShots;
    if (input.expectedRecordedShots !== maxShots || this.seriesShotCount !== maxShots) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Qualification retain-series decision requires ${maxShots} recorded shot(s), but the Lane has ${this.seriesShotCount}`,
      });
    }
    if (this.phase === 'SERIES_COMPLETE') return this;
    return this.with({ phase: 'SERIES_COMPLETE', timer: Timer.create(0) });
  }

  /**
   * Handles timer expiry (ACTIVE → SERIES_COMPLETE)
   *
   * Transitions to SERIES_COMPLETE regardless of series mode or stage mode.
   */
  expireTimer(): CompetitionState {
    this.assertNotFinished();
    if (!this.canUpdateTimer()) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot expire timer in phase: ${this.phase}`,
      });
    }

    return this.with({ phase: 'SERIES_COMPLETE', timer: this.expiredTimer() });
  }

  /**
   * Advances to the next stage (SERIES_COMPLETE → SERIES_ENTERED | STAGE_ENTERED | FINISHED)
   *
   * If the current stage has a next series, transitions to SERIES_ENTERED (advancing series within the same stage);
   * if there is a next stage, transitions to STAGE_ENTERED; otherwise transitions to FINISHED.
   */
  advanceToNextStage(): CompetitionState {
    this.assertNotFinished();
    if (this.phase !== 'SERIES_COMPLETE') {
      throw ErrorCatalog.createError('SERIES_NOT_COMPLETE', {
        detail: `Cannot advance from phase: ${this.phase}`,
      });
    }

    const stageConfig = this.currentStageConfig;
    const nextSeriesIndex = this.currentSeriesIndex + 1;

    // If there is a next series within the current stage (advancing series within the same stage)
    if (nextSeriesIndex < stageConfig.series.length && !(this.usesStageTimer && this.timer.isExpired)) {
      return this.with({
        phase: 'SERIES_ENTERED',
        currentSeriesIndex: nextSeriesIndex,
        seriesShotCount: 0,
      });
    }

    // If there is a next stage
    const nextStageIndex = this.currentStageIndex + 1;
    if (nextStageIndex < this.config.stages.length) {
      return this.with({
        phase: 'STAGE_ENTERED',
        currentStageIndex: nextStageIndex,
        currentSeriesIndex: 0,
        seriesShotCount: 0,
      });
    }

    // All stages complete
    return this.with({
      phase: 'FINISHED',
      finishedAt: Date.now(),
    });
  }

  /**
   * Resets to IDLE state (ACTIVE → IDLE)
   *
   * Returns to the state immediately after app launch. Resets timer, stage, and series.
   * Can only be called in the ACTIVE phase.
   */
  resetToIdle(): CompetitionState {
    this.assertNotFinished();
    if (this.phase !== 'ACTIVE') {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot reset to IDLE from phase: ${this.phase}`,
      });
    }

    return this.with({
      phase: 'IDLE',
      currentStageIndex: 0,
      currentSeriesIndex: 0,
      seriesShotCount: 0,
      timer: Timer.create(0),
    });
  }

  /**
   * Rewinds to the specified stage (SERIES_COMPLETE/SERIES_ENTERED/STAGE_ENTERED/ACTIVE[scored] → ACTIVE)
   *
   * Resets to the specified stage and reconfigures the timer.
   *
   * @param index - The stage index to rewind to (default: 0)
   */
  rewindToStage(index: number = 0): CompetitionState {
    this.assertNotFinished();
    if (
      this.phase !== 'SERIES_COMPLETE' &&
      this.phase !== 'SERIES_ENTERED' &&
      this.phase !== 'STAGE_ENTERED' &&
      this.phase !== 'ACTIVE'
    ) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot rewind to stage from phase: ${this.phase}`,
      });
    }

    return this.with({
      phase: 'ACTIVE',
      currentStageIndex: index,
      currentSeriesIndex: 0,
      seriesShotCount: 0,
      timer: stageStartTimer(this.config.stages[index]!),
    });
  }

  /**
   * Finishes the competition (any → FINISHED)
   */
  finish(): CompetitionState {
    this.assertNotFinished();
    return this.with({
      phase: 'FINISHED',
      finishedAt: Date.now(),
    });
  }

  /**
   * Updates the session ID (for session switching)
   */
  withSessionId(newSessionId: string): CompetitionState {
    return this.with({ sessionId: newSessionId });
  }

  /**
   * Advances the timer by n seconds
   *
   * @param seconds - The number of seconds to subtract
   */
  tickTimerBy(seconds: number): CompetitionState {
    return this.with({
      timer: this.timer.tickBy(seconds),
      athleteTargetMode: this.athleteTargetMode,
    });
  }

  /** Replaces the active timer with an explicitly authorized value. */
  replaceTimer(remainingSeconds: number, totalSeconds: number): CompetitionState {
    this.assertNotFinished();
    if (!this.canUpdateTimer()) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot replace timer from phase: ${this.phase}`,
      });
    }
    return this.with({
      timer: Timer.reconstruct(remainingSeconds, totalSeconds),
      athleteTargetMode: this.athleteTargetMode,
    });
  }

  /**
   * Determines whether a shot can be accepted
   */
  canAcceptShot(): boolean {
    return this.phase === 'ACTIVE' || this.phase === 'IDLE';
  }

  /** Selects a target mode without changing the session, progress or clock. */
  selectAthleteTargetMode(
    input: {
      competitionId: string;
      stageIndex: number;
      seriesIndex: number;
      mode: ReportedShotMode;
    },
    interruption: LaneInterruptionRecord | null,
    shots: readonly Shot[],
  ): CompetitionState {
    if (
      input.competitionId !== this.id ||
      input.stageIndex !== this.currentStageIndex ||
      input.seriesIndex !== this.currentSeriesIndex
    ) {
      throw ErrorCatalog.createError('ATHLETE_TARGET_CONTEXT_CHANGED');
    }
    if (this.phase !== 'ACTIVE') throw ErrorCatalog.createError('ATHLETE_TARGET_NOT_ACTIVE');
    if (this.currentSeriesConfig.targetModeControl !== 'ATHLETE') {
      throw ErrorCatalog.createError('ATHLETE_TARGET_NOT_CONTROLLED');
    }
    const targetMode = resolveCompetitionTargetMode(this, shots, interruption);
    if (targetMode.officialSighting) throw ErrorCatalog.createError('ATHLETE_TARGET_OFFICIAL_SIGHTING');
    const control = targetMode.athleteTargetControl!;
    if (input.mode === 'MATCH' && control.matchUnavailableReason === 'SIGHTING_REQUIRED') {
      throw ErrorCatalog.createError('ATHLETE_SIGHTING_REQUIRED');
    }
    if (input.mode === 'SIGHTING' ? !control.sightingAllowed : !control.matchAllowed) {
      throw ErrorCatalog.createError(
        input.mode === 'SIGHTING' ? 'ATHLETE_SIGHTING_CLOSED' : 'ATHLETE_MATCH_UNAVAILABLE',
      );
    }
    return this.with({ athleteTargetMode: input.mode });
  }

  /** Applies a commanded Sighting reset without changing progress, shots or the clock. */
  resetAthleteTargetToSighting(input: {
    competitionId: string;
    stageIndex: number;
    seriesIndex: number;
  }): CompetitionState {
    if (
      input.competitionId !== this.id ||
      input.stageIndex !== this.currentStageIndex ||
      input.seriesIndex !== this.currentSeriesIndex
    )
      throw ErrorCatalog.createError('ATHLETE_TARGET_CONTEXT_CHANGED');
    if (this.phase !== 'ACTIVE') throw ErrorCatalog.createError('ATHLETE_TARGET_NOT_ACTIVE');
    if (!isAthleteTargetSwitchSeries(this.currentStageConfig, this.currentSeriesConfig))
      throw ErrorCatalog.createError('ATHLETE_TARGET_NOT_CONTROLLED');
    return this.with({ athleteTargetMode: 'SIGHTING' });
  }

  // ── Guards ──

  /** A Qualification recovery decision applies only to the active or completed series of its timed program. */
  private assertQualificationRecoverySeries(programId: string, action: string): void {
    this.assertNotFinished();
    if (
      (this.phase !== 'ACTIVE' && this.phase !== 'SERIES_COMPLETE') ||
      this.currentSeriesConfig.timedTargetProgramId !== programId
    ) {
      throw ErrorCatalog.createError('INVALID_PHASE_TRANSITION', {
        detail: `Cannot ${action} for ${programId} from ${this.phase} at ${this.currentStageIndex}:${this.currentSeriesIndex}`,
      });
    }
  }

  private assertNotFinished(): void {
    if (this.phase === 'FINISHED') {
      throw ErrorCatalog.createError('COMPETITION_ALREADY_FINISHED', {
        detail: 'Cannot perform operation on a finished competition',
      });
    }
  }

  // ── Factory methods ──

  /** Creates an IDLE competition. */
  static create(id: string, sessionId: string, config: RoundConfig): CompetitionState {
    return new CompetitionState({
      id,
      sessionId,
      config,
      phase: 'IDLE',
      currentStageIndex: 0,
      currentSeriesIndex: 0,
      seriesShotCount: 0,
      timer: Timer.create(0),
      startedAt: null,
      finishedAt: null,
    });
  }

  static reconstruct(props: CompetitionStateProps): CompetitionState {
    return new CompetitionState(props);
  }
}

/** The timer a stage starts with: its stage timer, or none. */
function stageStartTimer(stage: StageDefinition): Timer {
  return stage.timer ? Timer.create(stage.timer.durationSeconds) : Timer.create(0);
}
