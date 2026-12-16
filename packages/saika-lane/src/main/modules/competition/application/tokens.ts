// SPDX-License-Identifier: MIT
/** Competition command and query tokens carry their input and output types for dispatch. */

import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import { defineQuery } from '@/main/shared-infra/cqrs/QueryBus';
import type { CompetitionStateDto, CompetitionTypeDto } from '@/shared/ipc/contracts';

/** Input for the start competition command */
export interface StartCompetitionInput {
  competitionTypeId: string;
  /** Existing ID supplied by a remote competition director. */
  competitionId?: string;
}

/** Return value of the start competition command */
export interface StartCompetitionResult {
  competitionId: string;
  sessionId: string;
}

/** Input for the start stage command */
export interface StartStageInput {
  competitionId: string;
}

/** Return value of the start stage command */
export interface StartStageResult {
  sessionId: string;
}

/** Input for the start next series command */
export interface StartNextSeriesInput {
  competitionId: string;
}

/** Input for the advance stage command */
export interface AdvanceStageInput {
  competitionId: string;
}

/** Input for the finish competition command */
export interface FinishCompetitionInput {
  competitionId: string;
}

/** Input for the athlete target mode command */
export interface SetAthleteTargetModeInput {
  competitionId: string;
  stageIndex: number;
  seriesIndex: number;
  mode: 'SIGHTING' | 'MATCH';
}

/** Input for the end stage command */
export interface EndStageInput {
  competitionId: string;
}

/** Input for the competition state query */
export interface GetCompetitionStateInput {
  competitionId: string;
}

export const StartCompetitionToken = defineCommand<StartCompetitionInput, StartCompetitionResult>('StartCompetition');

export const StartStageToken = defineCommand<StartStageInput, StartStageResult>('StartStage');

export const StartNextSeriesToken = defineCommand<StartNextSeriesInput>('StartNextSeries');

export const AdvanceStageToken = defineCommand<AdvanceStageInput>('AdvanceStage');

export const FinishCompetitionToken = defineCommand<FinishCompetitionInput>('FinishCompetition');

export const SetAthleteTargetModeToken = defineCommand<SetAthleteTargetModeInput, CompetitionStateDto>(
  'SetAthleteTargetMode',
);

export const EndStageToken = defineCommand<EndStageInput>('EndStage');

export const GetCompetitionStateToken = defineQuery<GetCompetitionStateInput, CompetitionStateDto>(
  'GetCompetitionState',
);

export const GetCompetitionTypesToken = defineQuery<void, CompetitionTypeDto[]>('GetCompetitionTypes');
