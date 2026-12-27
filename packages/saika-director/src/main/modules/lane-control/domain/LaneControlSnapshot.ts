// SPDX-License-Identifier: Apache-2.0
import type { RoundConfig } from '@/main/domain/roundConfig';
import type { LanePhase } from '@/shared/constants/competition';
import { Channel } from './Channel';
import { Player } from './Player';
import { Timer } from './Timer';
import { Shot, type ShotDisposition } from './Shot';
import type { LaneControlState } from './LaneControlState';

export interface ShotSnapshot {
  readonly shotNumber: number;
  readonly score: number;
  readonly seriesNumber: number;
  /** Missing in snapshots written before explicit shot-slot dispositions were introduced. */
  readonly disposition?: ShotDisposition;
}

export interface TimerSnapshot {
  readonly remainingSeconds: number;
  readonly totalSeconds: number;
}

export interface PlayerSnapshot {
  readonly name: string;
  readonly affiliation: string;
  readonly participantId?: string;
  readonly logoPath?: string;
}

/** Persist only these fields. New in-memory state must not silently change the stored format. */
export interface LaneControlSnapshot {
  readonly id: string;
  readonly channel: number;
  readonly player: PlayerSnapshot | null;
  readonly config: RoundConfig;
  readonly phase: LanePhase;
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly shotSlotInSeries: number;
  readonly timer: TimerSnapshot | null;
  readonly preparationShots: ShotSnapshot[];
  readonly matchShots: ShotSnapshot[];
  readonly shootoffShots: ShotSnapshot[];
  readonly eliminated: boolean;
  readonly eliminationRank: number | null;
  readonly lastShotTime: number | null;
  readonly relayNumber: number;
  readonly lastReceivedShotNumber: number | null;
  readonly matchShotsAtSeriesStart: number;
}

function serializeShots(shots: readonly Shot[]): ShotSnapshot[] {
  return shots.map((shot) => ({
    shotNumber: shot.shotNumber.value,
    score: shot.score.value,
    seriesNumber: shot.seriesNumber,
    disposition: shot.disposition,
  }));
}

function deserializeShots(snapshots: readonly ShotSnapshot[]): Shot[] {
  return snapshots.map((shot) =>
    Shot.create(shot.shotNumber, shot.score, shot.seriesNumber, shot.disposition ?? 'SCORED'),
  );
}

export function serializeLane(state: LaneControlState): LaneControlSnapshot {
  const { player, timer } = state;
  return {
    id: state.id,
    channel: state.channel.value,
    player: player
      ? {
          name: player.name,
          affiliation: player.affiliation,
          participantId: player.participantId,
          logoPath: player.logoPath,
        }
      : null,
    config: state.config,
    phase: state.phase,
    stageIndex: state.stageIndex,
    seriesIndex: state.seriesIndex,
    shotSlotInSeries: state.shotSlotInSeries,
    timer: timer
      ? {
          remainingSeconds: timer.remainingSeconds,
          totalSeconds: timer.totalSeconds,
        }
      : null,
    preparationShots: serializeShots(state.preparationShots),
    matchShots: serializeShots(state.matchShots),
    shootoffShots: serializeShots(state.shootoffShots),
    eliminated: state.eliminated,
    eliminationRank: state.eliminationRank,
    lastShotTime: state.lastShotTime,
    relayNumber: state.relayNumber,
    lastReceivedShotNumber: state.lastReceivedShotNumber,
    matchShotsAtSeriesStart: state.matchShotsAtSeriesStart,
  };
}

export function restoreLane(snapshot: LaneControlSnapshot): LaneControlState {
  return {
    id: snapshot.id,
    channel: Channel.create(snapshot.channel),
    player: snapshot.player
      ? Player.create(
          snapshot.player.name,
          snapshot.player.affiliation,
          snapshot.player.participantId,
          snapshot.player.logoPath,
        )
      : null,
    config: snapshot.config,
    phase: snapshot.phase,
    stageIndex: snapshot.stageIndex,
    seriesIndex: snapshot.seriesIndex,
    shotSlotInSeries: snapshot.shotSlotInSeries,
    timer: snapshot.timer ? Timer.restore(snapshot.timer.remainingSeconds, snapshot.timer.totalSeconds) : null,
    preparationShots: deserializeShots(snapshot.preparationShots),
    matchShots: deserializeShots(snapshot.matchShots),
    shootoffShots: deserializeShots(snapshot.shootoffShots),
    eliminated: snapshot.eliminated,
    eliminationRank: snapshot.eliminationRank,
    lastShotTime: snapshot.lastShotTime,
    relayNumber: snapshot.relayNumber,
    lastReceivedShotNumber: snapshot.lastReceivedShotNumber,
    matchShotsAtSeriesStart: snapshot.matchShotsAtSeriesStart,
  };
}
