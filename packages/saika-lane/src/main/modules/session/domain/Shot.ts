// SPDX-License-Identifier: Apache-2.0

import type { ScoringGaugeProfileId, TargetScoringProfileId } from '@sasakiuri/saika-rules';

import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';

import { parseShotCompetitionContext, type ShotCompetitionContext } from './ShotCompetitionContext';

export interface ShotEvidence {
  calculatedScore?: Score;

  receivedAt?: Date;
  sourceObservationId?: string;
  targetProfileId?: TargetScoringProfileId;
  scoringGaugeProfileId?: ScoringGaugeProfileId;
  competitionContext?: ShotCompetitionContext;
}

interface ShotProps extends ShotEvidence {
  impactPoint: ImpactPoint | null;
  score: Score;
  mode: Mode;
  timestamp: Date;
  shotNumber: number;
  seriesNumber: number;
  innerTen: boolean;
  deviceScore?: Score;
}

function validateShot(props: ShotProps): void {
  // Invariant: shotNumber must be an integer >= 1
  if (props.shotNumber < 1) {
    throw ErrorCatalog.createError('INVALID_SHOT', { detail: 'shotNumber must be an integer >= 1' });
  }
  if (!Number.isInteger(props.shotNumber)) {
    throw ErrorCatalog.createError('INVALID_SHOT', { detail: 'shotNumber must be an integer' });
  }

  // Invariant: seriesNumber must be an integer >= 0
  if (props.seriesNumber < 0) {
    throw ErrorCatalog.createError('INVALID_SHOT', { detail: 'seriesNumber must be an integer >= 0' });
  }
  if (!Number.isInteger(props.seriesNumber)) {
    throw ErrorCatalog.createError('INVALID_SHOT', { detail: 'seriesNumber must be an integer' });
  }

  // Invariant: timestamp must be a valid date/time
  if (isNaN(props.timestamp.getTime())) {
    throw ErrorCatalog.createError('INVALID_SHOT', { detail: 'timestamp must be a valid date/time' });
  }
  if (props.receivedAt !== undefined && isNaN(props.receivedAt.getTime())) {
    throw ErrorCatalog.createError('INVALID_SHOT', { detail: 'receivedAt must be a valid date/time' });
  }
}

/** Immutable shot, identified by ID. */
export class Shot {
  /** UUID. */
  readonly id: string;

  /**
   * Impact point (null for a miss shot)
   */
  readonly impactPoint: ImpactPoint | null;

  readonly score: Score;

  readonly mode: Mode;

  /**
   * Firing time
   */
  readonly timestamp: Date;

  /**
   * Shot number (1–N)
   */
  readonly shotNumber: number;

  /**
   * Series number (0=sighting, 1+=match series)
   */
  readonly seriesNumber: number;

  /**
   * Whether it is in the X ring (inner ten)
   * Based on physical X ring geometry determination (impactDistance <= xRingRadius)
   */
  readonly innerTen: boolean;

  /**
   * Score calculated by the target device (optional)
   */
  readonly deviceScore?: Score;

  /** Score independently calculated from coordinates by Saika Lane. */
  readonly calculatedScore: Score;

  /** Time at which Saika Lane received the observation. */
  readonly receivedAt: Date;

  /** Link to the immutable pre-rule observation journal, when available. */
  readonly sourceObservationId?: string;
  readonly competitionContext?: ShotCompetitionContext;

  /** Target face used for Lane's independent coordinate score. */
  readonly targetProfileId?: TargetScoringProfileId;

  /** Rule-selected scoring gauge used for Lane's independent coordinate score. */
  readonly scoringGaugeProfileId?: ScoringGaugeProfileId;

  private constructor(id: string, props: ShotProps) {
    this.id = id;
    this.impactPoint = props.impactPoint;
    this.score = props.score;
    this.mode = props.mode;
    this.timestamp = props.timestamp;
    this.shotNumber = props.shotNumber;
    this.seriesNumber = props.seriesNumber;
    this.innerTen = props.innerTen;
    this.deviceScore = props.deviceScore;
    this.calculatedScore = props.calculatedScore ?? props.score;
    this.receivedAt = props.receivedAt ?? props.timestamp;
    this.sourceObservationId = props.sourceObservationId;
    this.targetProfileId = props.targetProfileId;
    this.scoringGaugeProfileId = props.scoringGaugeProfileId;
    this.competitionContext =
      props.competitionContext === undefined ? undefined : parseShotCompetitionContext(props.competitionContext);

    Object.freeze(this);
  }

  static create(props: ShotProps): Shot {
    validateShot(props);
    return new Shot(crypto.randomUUID(), props);
  }

  /** Restores a shot with its existing ID. */
  static reconstruct(data: ShotProps & { id: string }): Shot {
    validateShot(data);
    return new Shot(data.id, data);
  }

  /** Compares shot IDs. */
  equals(other: Shot): boolean {
    return this.id === other.id;
  }

  /**
   * @deprecated Use the innerTen property directly
   */
  isInner(): boolean {
    return this.innerTen;
  }
}
