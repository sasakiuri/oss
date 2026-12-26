// SPDX-License-Identifier: Apache-2.0
/** Session command and query tokens carry their input and output types for dispatch. */

import type { LaneQuerySuccessResponse } from '@sasakiuri/saika-protocol';
import type { ScoringGaugeProfileId, TargetScoringProfileId } from '@sasakiuri/saika-rules';

import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import { defineQuery } from '@/main/shared-infra/cqrs/QueryBus';
import type { ShotHistoryDto } from '@/shared/ipc/contracts';

import type { ImpactPoint } from '../domain/ImpactPoint';
import type { Mode } from '../domain/Mode';
import type { ShotAcquisitionContext } from '../domain/ShotAcquisitionContext';
import type { ShotCompetitionContext } from '../domain/ShotCompetitionContext';

/** Input for the record impact point command */
export interface RecordShotInput {
  sessionId: string;
  impactPoint: ImpactPoint | null;
  timestamp: Date;
  /** Local receipt time, distinct from the target-provided firing time. */
  receivedAt?: Date;
  deviceScore?: number;
  reportedMode?: 'SIGHTING' | 'MATCH';
  /** Link to the immutable observation journal entry. */
  sourceObservationId?: string;
  /** Mode reported by the device (if omitted, the Session's mode is used) */
  mode?: Mode;
  /** Stage-selected target face; omitted for discipline defaults and practice. */
  targetProfileId?: TargetScoringProfileId;
  /** Event-selected scoring geometry; omitted to use the target face's practice default. */
  scoringGaugeProfileId?: ScoringGaugeProfileId;
  /** Opaque owner for an acquisition isolated from the normal series. */
  acquisitionContext?: ShotAcquisitionContext;
  competitionContext?: ShotCompetitionContext;
}

/** Input for the mode switch command */
export interface SwitchModeInput {
  sessionId: string;
  mode: Mode;
  preserveSeries?: boolean;
}

/** Input for the session reset command */
export interface ResetSessionInput {
  sessionId: string;
}

/** Input for the session score query */
export interface GetSessionScoreInput {
  sessionId: string;
}

/** Input for the shot history query */
export interface GetShotHistoryInput {
  sessionId: string;
}

export const RecordShotToken = defineCommand<RecordShotInput>('RecordShot', { changesRun: true });

export const SwitchModeToken = defineCommand<SwitchModeInput>('SwitchMode', { changesRun: true });

export const ResetSessionToken = defineCommand<ResetSessionInput>('ResetSession', { changesRun: true });

export type SessionScore = Extract<LaneQuerySuccessResponse, { method: 'get-score' }>['result'];

export const GetSessionScoreToken = defineQuery<GetSessionScoreInput, SessionScore>('GetSessionScore');

export const GetShotHistoryToken = defineQuery<GetShotHistoryInput, ShotHistoryDto>('GetShotHistory');
