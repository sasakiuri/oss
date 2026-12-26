// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { authoritativeTimer, isFiringPhase, timerDeadlineMs, timerKey } from '@/main/domain/competitionTimer';
import type { CompetitionPhase } from '@sasakiuri/saika-protocol/CompetitionState';

const timer = {
  timerScope: 'SERIES' as const,
  timerStartAt: '2026-09-10T00:00:00.000Z',
  timerDurationSeconds: 150,
  stageIndex: 1,
  seriesIndex: null,
};

describe('competition timer rules', () => {
  it('treats only SIGHTING and MATCH as firing phases', () => {
    const phases: CompetitionPhase[] = ['NOT_STARTED', 'SIGHTING', 'SIGHTING_COMPLETE', 'MATCH', 'MATCH_COMPLETE'];
    expect(phases.filter(isFiringPhase)).toEqual(['SIGHTING', 'MATCH']);
  });

  it('trusts the active timer of a firing phase unless a timer restart is pending', () => {
    expect(authoritativeTimer({ phase: 'MATCH', activeTimer: timer })).toBe(timer);
    expect(authoritativeTimer({ phase: 'MATCH' })).toBeNull();
    expect(authoritativeTimer({ phase: 'SIGHTING_COMPLETE', activeTimer: timer })).toBeNull();
    expect(
      authoritativeTimer({
        phase: 'SIGHTING',
        activeTimer: timer,
        pendingTimer: { action: 'timer-started', ...timer },
      }),
    ).toBeNull();
    expect(
      authoritativeTimer({
        phase: 'SIGHTING',
        activeTimer: timer,
        pendingTimer: { action: 'start-sighting', ...timer },
      }),
    ).toBe(timer);
  });

  it('identifies a timer run by scope, start, duration and position and ends it after its duration', () => {
    expect(timerKey(timer)).toBe('SERIES:2026-09-10T00:00:00.000Z:150:1:');
    expect(timerKey({ ...timer, seriesIndex: 2 })).toBe('SERIES:2026-09-10T00:00:00.000Z:150:1:2');
    expect(timerDeadlineMs(timer)).toBe(Date.parse('2026-09-10T00:02:30.000Z'));
  });
});
