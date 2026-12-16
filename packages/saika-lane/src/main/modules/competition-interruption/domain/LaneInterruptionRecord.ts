// SPDX-License-Identifier: MIT
import { requiredText, validTime } from '@/main/shared-infra/validation';

export const LANE_INTERRUPTION_STATUSES = ['PAUSED', 'RESUME_PENDING', 'SIGHTING', 'RUNNING_MATCH'] as const;

export type LaneInterruptionStatus = (typeof LANE_INTERRUPTION_STATUSES)[number];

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

/** Durable, independent state for one Lane interruption command sequence. */
export class LaneInterruptionRecord {
  private constructor(
    readonly competitionId: string,
    readonly interruptionId: string,
    readonly status: LaneInterruptionStatus,
    readonly pausedAt: Date,
    readonly capturedAt: Date,
    readonly capturedRemainingSeconds: number,
    readonly capturedTotalSeconds: number,
    readonly resumeAt: Date | null,
    readonly authorizedRemainingSeconds: number | null,
    readonly unlimitedSightingShots: boolean | null,
    readonly updatedAt: Date,
    readonly restartHold: boolean,
    readonly remainingTimeVerified: boolean,
    readonly clockContinuityLost: boolean,
  ) {
    Object.freeze(this);
  }

  static create(props: LaneInterruptionRecordProps): LaneInterruptionRecord {
    validateStatus(props.status);
    return new LaneInterruptionRecord(
      requiredText(props.competitionId, 'competitionId'),
      requiredText(props.interruptionId, 'interruptionId'),
      props.status,
      validTime(props.pausedAt, 'pausedAt'),
      validTime(props.capturedAt, 'capturedAt'),
      nonNegativeSeconds(props.capturedRemainingSeconds, 'capturedRemainingSeconds'),
      nonNegativeSeconds(props.capturedTotalSeconds, 'capturedTotalSeconds'),
      props.resumeAt ? validTime(props.resumeAt, 'resumeAt') : null,
      props.authorizedRemainingSeconds === undefined
        ? null
        : nonNegativeSeconds(props.authorizedRemainingSeconds, 'authorizedRemainingSeconds'),
      props.unlimitedSightingShots ?? null,
      validTime(props.updatedAt ?? new Date(), 'updatedAt'),
      props.restartHold === true,
      props.remainingTimeVerified ?? props.restartHold !== true,
      props.clockContinuityLost === true,
    );
  }

  static reconstruct(props: {
    competitionId: string;
    interruptionId: string;
    status: LaneInterruptionStatus;
    pausedAt: Date;
    capturedAt: Date;
    capturedRemainingSeconds: number;
    capturedTotalSeconds: number;
    resumeAt: Date | null;
    authorizedRemainingSeconds: number | null;
    unlimitedSightingShots: boolean | null;
    updatedAt: Date;
    restartHold?: boolean;
    remainingTimeVerified?: boolean;
    clockContinuityLost?: boolean;
  }): LaneInterruptionRecord {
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
