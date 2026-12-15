import { defineQuery } from '@/main/shared-infra/cqrs/QueryBus';
import type { GetScoreSheetsResponse } from '@/shared/ipc/contracts';

import type { LaneControl } from '../domain/LaneControl';

import type { LaneControlDto } from './queries/GetAllLaneControlsHandler';
import type { GetScoreSheetsQuery } from './queries/GetScoreSheetsHandler';

export const GetScoreSheetsToken = defineQuery<GetScoreSheetsQuery, GetScoreSheetsResponse>('GetScoreSheets');
export const GetAllLaneControlsToken = defineQuery<unknown, LaneControlDto[]>('GetAllLaneControls');
export const GetAllLanesToken = defineQuery<unknown, LaneControl[]>('GetAllLanes');
