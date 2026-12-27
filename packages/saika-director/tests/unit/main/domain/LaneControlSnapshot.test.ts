// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { Channel } from '@/main/modules/lane-control/domain/Channel';
import { LaneControl, type LaneControlSnapshot } from '@/main/modules/lane-control/domain/LaneControl';
import { buildFinalConfig } from '../../../helpers/testConfigs';

function savedLane(): LaneControlSnapshot {
  return {
    ...LaneControl.create('lane-B', Channel.create(2), buildFinalConfig(8), 3).toSnapshot(),
    player: { name: '\u4F0A\u85E4', affiliation: 'Tokyo', participantId: 'p2', logoPath: 'club.svg' },
    phase: 'ACTIVE',
    stageIndex: 2,
    seriesIndex: 1,
    shotSlotInSeries: 1,
    timer: { remainingSeconds: 4, totalSeconds: 50 },
    preparationShots: [{ shotNumber: 1, seriesNumber: 1, score: 8.9, disposition: 'SCORED' }],
    matchShots: [
      { shotNumber: 1, seriesNumber: 1, score: 10.3, disposition: 'SCORED' },
      { shotNumber: 2, seriesNumber: 1, score: 0, disposition: 'MISS' },
    ],
    shootoffShots: [{ shotNumber: 1, seriesNumber: 1, score: 0, disposition: 'SCORED' }],
    eliminated: true,
    eliminationRank: 6,
    lastShotTime: 12345678,
    lastReceivedShotNumber: 17,
    matchShotsAtSeriesStart: 1,
  };
}

describe('LaneControl persistence', () => {
  it('round trips stored state including distinct zero dispositions and independent shot lists', () => {
    const saved = savedLane();
    const lane = LaneControl.fromSnapshot(saved);
    expect(lane.timer?.elapsedSeconds).toBe(46);
    expect(lane.channel.value).toBe(2);
    expect(lane.matchShots[1]?.isMiss).toBe(true);
    expect(lane.shootoffShots[0]?.isMiss).toBe(false);
    const exported = lane.toSnapshot();
    expect(exported).toStrictEqual(saved);

    saved.matchShots.pop();
    exported.preparationShots.pop();
    exported.shootoffShots.pop();
    expect(lane.toSnapshot()).toStrictEqual(savedLane());
  });

  it('keeps nulls and upgrades legacy shot arrays without carrying unrelated persisted fields', () => {
    const legacy = { shotNumber: 1, score: 0, seriesNumber: 1, obsolete: true };
    const raw = {
      ...savedLane(),
      player: null,
      timer: null,
      preparationShots: [legacy],
      matchShots: [legacy],
      shootoffShots: [legacy],
      obsolete: true,
    };
    const restored = LaneControl.fromSnapshot(raw).toSnapshot();
    const normalized = [{ shotNumber: 1, score: 0, seriesNumber: 1, disposition: 'SCORED' }];
    expect(restored).not.toHaveProperty('obsolete');
    expect(restored.player).toBeNull();
    expect(restored.timer).toBeNull();
    expect(restored.preparationShots).toStrictEqual(normalized);
    expect(restored.matchShots).toStrictEqual(normalized);
    expect(restored.shootoffShots).toStrictEqual(normalized);
  });

  it('restores through domain factories so corrupted state still fails validation', () => {
    const lane = savedLane();
    expect(() => LaneControl.fromSnapshot({ ...lane, channel: 0 })).toThrow();
    expect(() => LaneControl.fromSnapshot({ ...lane, player: { name: ' ', affiliation: '' } })).toThrow(
      'Player name cannot be empty',
    );
    expect(() =>
      LaneControl.fromSnapshot({
        ...lane,
        matchShots: [{ shotNumber: 1, seriesNumber: 1, score: 1, disposition: 'MISS' }],
      }),
    ).toThrow('A missed shot slot must have a score of zero');
  });
});
