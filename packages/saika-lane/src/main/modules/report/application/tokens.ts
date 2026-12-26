// SPDX-License-Identifier: Apache-2.0
/** Report command and query tokens carry their input and output types for dispatch. */

import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';
import { defineQuery } from '@/main/shared-infra/cqrs/QueryBus';
import type { ScoreSheetDto } from '@/shared/ipc/contracts';

/** Input for the open print window command */
export interface OpenPrintWindowInput {
  sessionId: string;
}

/** Input for the score sheet retrieval query */
export interface GetScoreSheetInput {
  sessionId: string;
}

export const OpenPrintWindowToken = defineCommand<OpenPrintWindowInput>('OpenPrintWindow', { changesRun: false });

export const GetScoreSheetToken = defineQuery<GetScoreSheetInput, ScoreSheetDto>('GetScoreSheet');
