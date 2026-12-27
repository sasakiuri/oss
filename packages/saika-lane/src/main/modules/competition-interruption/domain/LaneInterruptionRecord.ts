// SPDX-License-Identifier: Apache-2.0
import { requiredText, validTime } from '@/main/shared-infra/validation';
import { LANE_INTERRUPTION_STATUSES, type LaneInterruptionStatus } from '@/shared/types/LaneInterruptionStatus';

export interface ResumeLaneCompetitionInput {
  competitionId: string;
  interruptionId: string;
  timerStartAt: Date;
  authorizedRemainingSeconds: number;
  unlimitedSightingShots: boolean;
}

export interface LaneInterruptionRecordProps {
  competitionId: string;
  interruptionId: string;
  status: LaneInterruptionStatus;
  pausedAt: Date;
  capturedAt: Date;
  capturedRemainingSeconds: number;
  capturedTotalSeconds: number;
  resumeAt?: Date;
  authorizedRemainingSeconds?: number;
  unlimitedSightingShots?: boolean;
  updatedAt?: Date;
  restartHold?: boolean;
  remainingTimeVerified?: boolean;
  clockContinuityLost?: boolean;
}

export type RestoredInterruption = Omit<
  LaneInterruptionRecordProps,
  'resumeAt' | 'authorizedRemainingSeconds' | 'unlimitedSightingShots' | 'updatedAt'
> & {
  resumeAt: Date | null;
  authorizedRemainingSeconds: number | null;
  unlimitedSightingShots: boolean | null;
  updatedAt: Date;
};

/** Durable, independent state for one Lane interruption command sequence. */
export class LaneInterruptionRecord {
  readonly competitionId: string;
  readonly interruptionId: string;
  readonly status: LaneInterruptionStatus;
  readonly pausedAt: Date;
  readonly capturedAt: Date;
  readonly capturedRemainingSeconds: number;
  readonly capturedTotalSeconds: number;
  readonly resumeAt: Date | null;
  readonly authorizedRemainingSeconds: number | null;
  readonly unlimitedSightingShots: boolean | null;
  readonly updatedAt: Date;
  readonly restartHold: boolean;
  readonly remainingTimeVerified: boolean;
  readonly clockContinuityLost: boolean;

  private constructor(props: LaneInterruptionRecordProps) {
    validateStatus(props.status);
    this.competitionId = requiredText(props.competitionId, 'competitionId');
    this.interruptionId = requiredText(props.interruptionId, 'interruptionId');
    this.status = props.status;
    this.pausedAt = validTime(props.pausedAt, 'pausedAt');
    this.capturedAt = validTime(props.capturedAt, 'capturedAt');
    this.capturedRemainingSeconds = nonNegativeSeconds(props.capturedRemainingSeconds, 'capturedRemainingSeconds');
    this.capturedTotalSeconds = nonNegativeSeconds(props.capturedTotalSeconds, 'capturedTotalSeconds');
    this.resumeAt = props.resumeAt ? validTime(props.resumeAt, 'resumeAt') : null;
    this.authorizedRemainingSeconds =
      props.authorizedRemainingSeconds === undefined
        ? null
        : nonNegativeSeconds(props.authorizedRemainingSeconds, 'authorizedRemainingSeconds');
    this.unlimitedSightingShots = props.unlimitedSightingShots ?? null;
    this.updatedAt = validTime(props.updatedAt ?? new Date(), 'updatedAt');
    this.restartHold = props.restartHold === true;
    this.remainingTimeVerified = props.remainingTimeVerified ?? props.restartHold !== true;
    this.clockContinuityLost = props.clockContinuityLost === true;
    Object.freeze(this);
  }

  static create(props: LaneInterruptionRecordProps): LaneInterruptionRecord {
    return new LaneInterruptionRecord(props);
  }

  /** The capture survives a grant. Restart holds and lost continuity apply only while paused. */
  private capture() {
    return {
      competitionId: this.competitionId,
      interruptionId: this.interruptionId,
      pausedAt: this.pausedAt,
      capturedAt: this.capturedAt,
      capturedRemainingSeconds: this.capturedRemainingSeconds,
      capturedTotalSeconds: this.capturedTotalSeconds,
      remainingTimeVerified: this.remainingTimeVerified,
    };
  }

  prepareResume(input: ResumeLaneCompetitionInput): LaneInterruptionRecord {
    return LaneInterruptionRecord.create({
      ...this.capture(),
      status: 'RESUME_PENDING',
      resumeAt: input.timerStartAt,
      authorizedRemainingSeconds: input.authorizedRemainingSeconds,
      unlimitedSightingShots: input.unlimitedSightingShots,
    });
  }

  applyResume(): LaneInterruptionRecord {
    return this.withGrant(this.unlimitedSightingShots ? 'SIGHTING' : 'RUNNING_MATCH');
  }

  resumeMatch(): LaneInterruptionRecord {
    return this.withGrant('RUNNING_MATCH');
  }

  private withGrant(status: 'SIGHTING' | 'RUNNING_MATCH'): LaneInterruptionRecord {
    return LaneInterruptionRecord.create({
      ...this.capture(),
      status,
      resumeAt: this.resumeAt ?? undefined,
      authorizedRemainingSeconds: this.authorizedRemainingSeconds ?? undefined,
      unlimitedSightingShots: this.unlimitedSightingShots ?? undefined,
    });
  }

  static reconstruct(props: RestoredInterruption): LaneInterruptionRecord {
    return LaneInterruptionRecord.create({
      ...props,
      resumeAt: props.resumeAt ?? undefined,
      authorizedRemainingSeconds: props.authorizedRemainingSeconds ?? undefined,
      unlimitedSightingShots: props.unlimitedSightingShots ?? undefined,
    });
  }
}

function validateStatus(value: LaneInterruptionStatus): void {
  if (!LANE_INTERRUPTION_STATUSES.includes(value)) throw new Error('status is invalid');
}

/** Interruption records keep their own wording, "<name> must be non-negative", in MQTT acknowledgements. */
function nonNegativeSeconds(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be non-negative`);
  return value;
}
