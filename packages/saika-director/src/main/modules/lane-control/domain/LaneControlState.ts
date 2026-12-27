// SPDX-License-Identifier: Apache-2.0
import type { RoundConfig } from '@/main/domain/roundConfig';
import type { LanePhase } from '@/shared/constants/competition';
import type { Channel } from './Channel';
import type { Player } from './Player';
import type { Shot } from './Shot';
import type { Timer } from './Timer';

export interface LaneControlState {
  readonly id: string;
  readonly channel: Channel;
  readonly player: Player | null;
  readonly config: RoundConfig;
  readonly phase: LanePhase;
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly shotSlotInSeries: number;
  readonly timer: Timer | null;
  readonly preparationShots: Shot[];
  readonly matchShots: Shot[];
  readonly shootoffShots: Shot[];
  readonly eliminated: boolean;
  readonly eliminationRank: number | null;
  readonly lastShotTime: number | null;
  readonly relayNumber: number;
  readonly lastReceivedShotNumber: number | null;
  readonly matchShotsAtSeriesStart: number;
}

export type MutablePatch = Partial<Omit<LaneControlState, 'id' | 'channel' | 'config'>>;
