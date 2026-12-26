// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  localProgressButtons,
  localProgressCommand,
  localProgressControls,
  type ProgressCompetition,
} from '@/renderer/presentation/policies/localProgressControls';

describe('interruption progress and athlete controls', () => {
  it.each(['PAUSED', 'RESUME_PENDING'] as const)(
    'keeps athlete Sighting/Match available during %s while locking progress',
    (status) => {
      const membership = {
        hydrated: true,
        hydrationFailed: false,
        membership: { competitionId: 'joined', revision: 1 },
      };
      const competition = {
        phase: 'ACTIVE' as const,
        interruption: { status },
        targetControl: {
          status: 'loaded' as const,
          value: {
            officialSighting: false,
            matchUnavailableReason: null,
            sightingAllowed: true,
            matchAllowed: true,
            selected: null,
            effective: 'MATCH' as const,
          },
        },
      };
      expect(localProgressControls(membership, 'sighting', competition).allowed).toBe(true);
      expect(localProgressControls(membership, 'match', competition).allowed).toBe(true);
      expect(localProgressControls(membership, 'progress', competition)).toMatchObject({
        allowed: false,
        reason: 'Await Director instruction',
      });
    },
  );
  it('uses the hydration reason rather than implying standalone before membership is known', () => {
    expect(
      localProgressControls({ membership: null, hydrated: false, hydrationFailed: false }, 'progress', {
        phase: 'ACTIVE',
        interruption: { status: 'PAUSED' },
        targetControl: { status: 'unavailable', retryCompetitionId: null },
      }),
    ).toMatchObject({ reason: 'Director membership is not yet available' });
  });
  it.each([
    [{ membership: null, hydrated: false, hydrationFailed: true }, 'Director membership could not be loaded'],
    [{ membership: null, hydrated: true, hydrationFailed: false }, 'Director membership is not yet available'],
  ])('gives the membership reason during an interruption and without one', (membershipState, reason) => {
    const interrupted = {
      phase: 'ACTIVE',
      interruption: { status: 'PAUSED' },
      targetControl: { status: 'unavailable', retryCompetitionId: null },
    } as const;

    expect(localProgressControls(membershipState, 'progress', interrupted)).toEqual({ allowed: false, reason });
    expect(localProgressControls(membershipState)).toEqual({ allowed: false, reason });
  });
  it('tells a standalone stopped run from a Director-controlled one', () => {
    const interrupted = {
      phase: 'ACTIVE',
      interruption: { status: 'RESUME_PENDING' },
      targetControl: { status: 'unavailable', retryCompetitionId: null },
    } as const;
    const standalone = { membership: { competitionId: null, revision: 1 }, hydrated: true, hydrationFailed: false };

    expect(localProgressControls(standalone, 'progress', interrupted)).toEqual({
      allowed: false,
      reason: 'Finish the stopped saved run before starting again',
    });
    expect(localProgressControls(standalone)).toEqual({ allowed: true, reason: undefined });
    expect(localProgressControls({ ...standalone, membership: { competitionId: 'joined', revision: 2 } })).toEqual({
      allowed: false,
      reason: 'Competition progress is controlled by Director',
    });
  });
});

describe('progress buttons and commands', () => {
  const standalone = { hydrated: true, hydrationFailed: false, membership: { competitionId: null, revision: 1 } };
  const joined = { hydrated: true, hydrationFailed: false, membership: { competitionId: 'remote', revision: 1 } };
  const athleteControl = {
    officialSighting: false,
    matchUnavailableReason: null,
    sightingAllowed: true,
    matchAllowed: false,
    selected: 'SIGHTING' as const,
    effective: 'SIGHTING' as const,
  };
  const competition = (
    overrides: Partial<ProgressCompetition> & Pick<ProgressCompetition, 'phase'>,
  ): ProgressCompetition => ({
    competitionId: 'comp-1',
    scored: false,
    interruption: null,
    targetControl: { status: 'loaded', value: null },
    ...overrides,
  });
  const noShots = { shotCount: 0, currentSeriesStartIndex: 0 };
  const shotInSeries = { shotCount: 3, currentSeriesStartIndex: 2 };
  const shotsBeforeSeries = { shotCount: 2, currentSeriesStartIndex: 2 };

  it.each([
    ['IDLE', false, [true, false, false], 'Next Stage', [false, false]],
    ['ACTIVE', false, [true, true, true], 'End Preparation', [true, false]],
    ['ACTIVE', true, [true, false, false], 'Next Stage', [false, true]],
    ['SERIES_COMPLETE', true, [true, true, true], 'Advance', [false, false]],
    ['SERIES_ENTERED', true, [true, true, false], 'Next Stage', [false, false]],
    ['STAGE_ENTERED', true, [true, true, false], 'Next Stage', [false, false]],
    ['FINISHED', true, [false, false, false], 'Next Stage', [false, false]],
  ] as const)(
    'enables the buttons of %s (scored=%s) as %j, labels Next Stage %s and marks the active mode %j',
    (phase, scored, enabled, nextStageLabel, active) => {
      const buttons = localProgressButtons(standalone, competition({ phase, scored }));
      expect([buttons.sighting.enabled, buttons.match.enabled, buttons.nextStage.enabled]).toEqual(enabled);
      expect([buttons.sighting.label, buttons.match.label, buttons.nextStage.label]).toEqual([
        'Preparation',
        'Match',
        nextStageLabel,
      ]);
      expect([buttons.sighting.active, buttons.match.active]).toEqual(active);
    },
  );

  it('keeps Preparation and Match available without a competition, but not Next Stage', () => {
    const buttons = localProgressButtons(standalone, competition({ competitionId: null, phase: 'IDLE' }));
    expect([buttons.sighting.enabled, buttons.match.enabled, buttons.nextStage.enabled]).toEqual([true, true, false]);
  });

  it('labels the athlete series Sighting / Match and follows the effective mode', () => {
    const buttons = localProgressButtons(
      joined,
      competition({ phase: 'ACTIVE', targetControl: { status: 'loaded', value: athleteControl } }),
    );
    expect(buttons.sighting).toMatchObject({ label: 'Sighting', enabled: true, active: true });
    expect(buttons.match).toMatchObject({
      label: 'Match',
      enabled: false,
      active: false,
      reason: 'This position change allows Sighting only',
    });
    expect(buttons.nextStage).toMatchObject({
      enabled: false,
      reason: 'Competition progress is controlled by Director',
    });
  });

  it.each(['PAUSED', 'RESUME_PENDING'] as const)(
    'blocks standalone progress buttons and keys in %s without blocking athlete selection or retries',
    (status) => {
      const stopped = competition({ phase: 'ACTIVE', interruption: { status } });
      const buttons = localProgressButtons(standalone, stopped);
      for (const action of ['sighting', 'match'] as const) {
        expect(buttons[action].enabled).toBe(false);
        expect(buttons[action].reason).toBe('Finish the stopped saved run before starting again');
        for (const session of [noShots, shotInSeries]) {
          expect(localProgressCommand(action, standalone, stopped, session)).toEqual({ kind: 'none' });
        }
        const unavailable = competition({
          ...stopped,
          targetControl: { status: 'unavailable', retryCompetitionId: null },
        });
        expect(localProgressCommand(action, standalone, unavailable, noShots)).toEqual({ kind: 'retryTargetControl' });
      }
      const athlete = competition({
        ...stopped,
        scored: true,
        targetControl: { status: 'loaded', value: athleteControl },
      });
      expect(localProgressCommand('sighting', standalone, athlete, noShots)).toEqual({
        kind: 'selectTargetMode',
        mode: 'SIGHTING',
      });
    },
  );

  it('retries unavailable target controls from the disabled mode buttons', () => {
    const unavailable = competition({
      phase: 'ACTIVE',
      targetControl: { status: 'unavailable', retryCompetitionId: null },
    });
    const buttons = localProgressButtons(standalone, unavailable);
    expect([buttons.sighting.retriesWhileDisabled, buttons.sighting.enabled, buttons.sighting.active]).toEqual([
      true,
      false,
      false,
    ]);
    expect(localProgressCommand('match', standalone, unavailable, noShots)).toEqual({ kind: 'retryTargetControl' });
    expect(
      localProgressCommand(
        'match',
        standalone,
        { ...unavailable, targetControl: { status: 'loading', retryCompetitionId: null } },
        noShots,
      ),
    ).toEqual({ kind: 'none' });
  });

  it('does nothing after the competition finished and while Director controls the progress', () => {
    for (const action of ['sighting', 'match', 'nextStage'] as const) {
      expect(localProgressCommand(action, standalone, competition({ phase: 'FINISHED' }), shotInSeries)).toEqual({
        kind: 'none',
      });
      expect(localProgressCommand(action, joined, competition({ phase: 'ACTIVE' }), shotInSeries)).toEqual({
        kind: 'none',
      });
    }
  });

  it('selects the target mode in the athlete series, also while Director controls the progress', () => {
    const athlete = competition({
      phase: 'ACTIVE',
      targetControl: { status: 'loaded', value: { ...athleteControl, matchAllowed: true } },
    });
    expect(localProgressCommand('sighting', joined, athlete, shotInSeries)).toEqual({
      kind: 'selectTargetMode',
      mode: 'SIGHTING',
    });
    expect(localProgressCommand('match', joined, athlete, shotInSeries)).toEqual({
      kind: 'selectTargetMode',
      mode: 'MATCH',
    });
  });

  it.each([
    ['IDLE', shotInSeries, null],
    ['ACTIVE', noShots, null],
    [
      'ACTIVE',
      shotsBeforeSeries,
      'End this session and wait to start again? The current session will be saved as finished.',
    ],
    [
      'SERIES_COMPLETE',
      shotsBeforeSeries,
      'End this session and start the first stage again? The current session will be saved as finished.',
    ],
  ] as const)('starts the first stage again from %s, asking %s', (phase, session, confirmation) => {
    expect(localProgressCommand('sighting', standalone, competition({ phase, scored: true }), session)).toEqual({
      kind: 'progress',
      steps: [{ command: 'startStage', competitionId: 'comp-1' }],
      confirmation,
      resetsPreparationNumbers: true,
    });
  });

  it.each([
    ['ACTIVE', false, ['endStage', 'advanceStage', 'startNextSeries'], 'End preparation and start the match?'],
    ['ACTIVE', true, [], null],
    ['IDLE', false, [], null],
    ['SERIES_COMPLETE', true, ['advanceStage', 'startNextSeries'], null],
    ['SERIES_COMPLETE', false, ['advanceStage', 'startNextSeries'], null],
    ['SERIES_ENTERED', true, ['startNextSeries'], null],
    ['STAGE_ENTERED', true, ['startNextSeries'], null],
  ] as const)('starts the match from %s (scored=%s) with %j', (phase, scored, commands, confirmation) => {
    expect(localProgressCommand('match', standalone, competition({ phase, scored }), shotInSeries)).toEqual({
      kind: 'progress',
      steps: commands.map((command) => ({ command, competitionId: 'comp-1' })),
      confirmation,
      resetsPreparationNumbers: false,
    });
  });

  it.each([
    ['ACTIVE', false, ['endStage']],
    ['SERIES_COMPLETE', true, ['advanceStage']],
    ['SERIES_ENTERED', true, []],
  ] as const)('runs Next Stage from %s (scored=%s) as %j', (phase, scored, commands) => {
    expect(localProgressCommand('nextStage', standalone, competition({ phase, scored }), noShots)).toEqual({
      kind: 'progress',
      steps: commands.map((command) => ({ command, competitionId: 'comp-1' })),
      confirmation: null,
      resetsPreparationNumbers: false,
    });
  });

  it.each([
    ['sighting', 'SIGHTING', 'Start a new Preparation series?', true],
    ['match', 'MATCH', 'Start a new Match series?', false],
  ] as const)(
    'switches the standalone session to %s, asking only with shots in the series',
    (action, mode, question, resets) => {
      const idle = competition({ competitionId: null, phase: 'IDLE' });
      const switching = {
        kind: 'progress',
        steps: [{ command: 'switchMode', mode }],
        resetsPreparationNumbers: resets,
      };
      expect(localProgressCommand(action, standalone, idle, shotInSeries)).toEqual({
        ...switching,
        confirmation: question,
      });
      expect(localProgressCommand(action, standalone, idle, shotsBeforeSeries)).toEqual({
        ...switching,
        confirmation: null,
      });
      expect(localProgressCommand('nextStage', standalone, idle, shotInSeries)).toEqual({ kind: 'none' });
    },
  );
});
