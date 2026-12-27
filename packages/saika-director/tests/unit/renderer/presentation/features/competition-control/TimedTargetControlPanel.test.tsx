// SPDX-License-Identifier: Apache-2.0
import { directorLane } from '../../../../../helpers/renderer/laneSnapshot';
import { ISSF_2026_P25 } from '@sasakiuri/saika-rules';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TimedTargetControlPanel } from '@/renderer/presentation/features/competition-control/TimedTargetControlPanel';
import { competitionTypeFromRulePack } from '@/shared/competitionTypes';
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const LANE_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const SEQUENCE_ID = '44444444-4444-4444-8444-444444444444';
const AT = '2026-09-03T00:00:00.000Z';

function createLane(hardware: DirectorLaneSnapshotDto['hardware'] = null): DirectorLaneSnapshotDto {
  return directorLane({
    laneId: LANE_ID,
    laneAlias: 'Lane 1',
    firingPointNumber: 1,
    hardware,
    competitionState: {
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      sessionId: SESSION_ID,
      phase: 'MATCH',
      currentStage: { index: 1, name: 'Precision Stage', scored: true, totalSeries: 6 },
      currentSeries: { index: 0, shotsRecorded: 0, maxShots: 5 },
      awaitingSeriesStart: false,
      publishedAt: AT,
    },
    timedTargetState: {
      schemaVersion: 1,
      laneId: LANE_ID,
      sequenceId: SEQUENCE_ID,
      competitionId: COMPETITION_ID,
      programId: 'P25_MATCH_PRECISION_240',
      programLabel: 'Precision competition series',
      purpose: 'MATCH',
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
      ruleReference: '6.4.13, 8.7.6.4(g)',
      phase: 'CANCELLED',
      signal: 'RED',
      shotWindowOpen: false,
      exposureIndex: null,
      exposureCount: 1,
      acceptedShotsInExposure: 0,
      loadAt: AT,
      attentionAt: AT,
      completesAt: '2026-09-03T00:04:07.300Z',
      nextLoadAllowedAt: AT,
      nextTransitionAt: null,
      terminalReason: 'Range interruption',
      enforcementMode: 'REQUIRED',
      publishedAt: AT,
    },
    lastSeenAt: AT,
  });
}

describe('TimedTargetControlPanel', () => {
  it('withdraws each firing signal at its edge without assuming the sequence ended', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(AT) + 8000);
      const lane = createLane();
      const firing = {
        ...lane.timedTargetState!,
        phase: 'FIRING' as const,
        signal: 'GREEN' as const,
        shotWindowOpen: true,
        exposureIndex: 0,
        terminalReason: null,
        nextTransitionAt: '2026-09-03T00:00:08.125Z',
      };
      const onCancel = vi.fn().mockResolvedValue(undefined);
      const props = {
        definition: competitionTypeFromRulePack(ISSF_2026_P25),
        phase: 'MATCH',
        lanes: [{ ...lane, timedTargetState: firing }],
        connected: true,
        disabled: false,
        onStart: vi.fn(),
        onCancel,
      };
      const view = render(<TimedTargetControlPanel {...props} />);
      await act(async () => vi.advanceTimersByTimeAsync(124));
      expect(screen.getByText('GREEN · FIRING')).toBeVisible();
      expect(screen.getByText('0.1 s')).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(screen.queryByText('GREEN · FIRING')).not.toBeInTheDocument();
      expect(screen.getByText('Awaiting current signal')).toBeVisible();
      expect(screen.getByRole('button', { name: 'LOAD / run match series' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: /Cancel 44444444/ }));
      expect(onCancel).toHaveBeenCalledWith(SEQUENCE_ID, [LANE_ID]);

      vi.setSystemTime(Date.now() - 1000);
      view.rerender(<TimedTargetControlPanel {...props} lanes={structuredClone(props.lanes)} />);
      await act(async () => vi.advanceTimersByTimeAsync(100));
      expect(screen.getByText('Awaiting current signal')).toBeVisible();
      const afterTime = {
        ...firing,
        phase: 'AFTER_TIME' as const,
        signal: 'RED' as const,
        nextTransitionAt: '2026-09-03T00:00:08.425Z',
      };
      view.rerender(<TimedTargetControlPanel {...props} lanes={[{ ...lane, timedTargetState: afterTime }]} />);
      expect(screen.getByText('RED · AFTER TIME')).toBeVisible();
      await act(async () => vi.advanceTimersByTimeAsync(200));
      expect(screen.getByText('Awaiting current signal')).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['disconnected', 'stopped', 'closed window', 'missing deadline'])(
    'withholds a green signal with %s telemetry',
    (condition) => {
      const lane = createLane();
      lane.timedTargetState = {
        ...lane.timedTargetState!,
        phase: 'FIRING',
        signal: 'GREEN',
        shotWindowOpen: condition !== 'closed window',
        exposureIndex: 0,
        terminalReason: null,
        completesAt: new Date(Date.now() + 12000).toISOString(),
        nextTransitionAt: condition === 'missing deadline' ? null : new Date(Date.now() + 10000).toISOString(),
      };
      if (condition === 'stopped') {
        lane.safetyState = {
          status: 'STOPPED',
          laneId: LANE_ID,
          safetyStopId: SEQUENCE_ID,
          stoppedBy: 'CRO',
          stoppedAt: AT,
          reason: 'Range stop',
          timerSnapshot: null,
          clearedAt: null,
          clearedBy: null,
          clearanceReason: null,
          publishedAt: AT,
        };
      }
      render(
        <TimedTargetControlPanel
          connected={condition !== 'disconnected'}
          definition={competitionTypeFromRulePack(ISSF_2026_P25)}
          phase="MATCH"
          lanes={[lane]}
          disabled={false}
          onStart={vi.fn()}
          onCancel={vi.fn()}
        />,
      );
      expect(screen.queryByText('GREEN · FIRING')).not.toBeInTheDocument();
      expect(screen.getByText(condition === 'stopped' ? 'Safety STOP' : 'Awaiting current signal')).toBeVisible();
    },
  );

  it('keeps LOAD unavailable if an UNLOAD receipt lacks the required pause deadline', () => {
    const lane = createLane();
    lane.timedTargetState!.commandPause = {
      mode: 'REQUIRED',
      ruleReference: '8.7.6.4(d)',
      minimumSeconds: 60,
      unloadAt: AT,
      officialName: 'CRO',
      nextLoadAllowedAt: null,
      blocked: true,
    };
    render(
      <TimedTargetControlPanel
        connected
        definition={competitionTypeFromRulePack(ISSF_2026_P25)}
        phase="MATCH"
        lanes={[lane]}
        disabled={false}
        onStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('Pause unconfirmed')).toBeVisible();
    expect(screen.getByRole('button', { name: 'LOAD / run match series' })).toBeDisabled();
  });

  it('shows reported policy settings before any target sequence has run', () => {
    const lane = createLane({
      laneId: LANE_ID,
      laneAlias: 'Lane 1',
      connection: { status: 'connected' },
      appVersion: '0.4.0',
      publishedAt: AT,
      capabilities: {
        competitionProtocolVersions: [1],
        rulePacks: [],
        timedTargetPolicy: {
          enforcementMode: 'DISABLED',
          shotTiming: { mode: 'BOUNDED', maximumReceiptDelayMilliseconds: null, clockUncertaintyMilliseconds: 15 },
        },
      },
    });
    lane.timedTargetState = undefined;
    render(
      <TimedTargetControlPanel
        connected
        definition={competitionTypeFromRulePack(ISSF_2026_P25)}
        phase="MATCH"
        lanes={[lane]}
        disabled={false}
        onStart={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole('cell', { name: 'disabled' })).toBeVisible();
    expect(
      screen.getByRole('cell', { name: 'Review uncertain timing; reception unknown ms; clock ±15 ms' }),
    ).toBeVisible();
  });

  it('keeps match restart available after cancellation without coupling it to transient sighting telemetry', () => {
    const onStart = vi.fn().mockResolvedValue(undefined);
    render(
      <TimedTargetControlPanel
        connected
        definition={competitionTypeFromRulePack(ISSF_2026_P25)}
        phase="MATCH"
        lanes={[createLane()]}
        disabled={false}
        onStart={onStart}
        onCancel={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByRole('button', { name: 'Run configured sighting series' })).toBeEnabled();
    const matchButton = screen.getByRole('button', { name: 'LOAD / run match series' });
    expect(matchButton).toBeEnabled();
    fireEvent.click(matchButton);

    expect(onStart).toHaveBeenCalledWith({
      programId: 'P25_MATCH_PRECISION_240',
      purpose: 'MATCH',
      stageIndex: 1,
      seriesIndex: 0,
    });
  });

  it('requires external actuation verification when Lane reports no physical integration', () => {
    render(
      <TimedTargetControlPanel
        connected
        definition={competitionTypeFromRulePack(ISSF_2026_P25)}
        phase="MATCH"
        lanes={[
          createLane({
            laneId: LANE_ID,
            laneAlias: 'Lane 1',
            connection: { status: 'connected', manufacturer: 'SIUS', deviceId: 'HS25' },
            appVersion: '0.3.0',
            capabilities: {
              competitionProtocolVersions: [1],
              rulePacks: [],
              targetIntegration: {
                schemaVersion: 1,
                timedTarget: { actuation: 'NOT_INTEGRATED', feedback: 'NOT_INTEGRATED' },
              },
            },
            publishedAt: AT,
          }),
        ]}
        disabled={false}
        onStart={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByText('HS25')).toBeInTheDocument();
    expect(screen.getByText('External actuation + verification')).toBeInTheDocument();
    expect(screen.getByText(/Operate and visually verify the external signal system/)).toHaveTextContent(
      'ISSF 8.7.6.3(h)',
    );
  });

  it('records an actual UNLOAD time while a required pause gates the next LOAD', () => {
    const lane = createLane();
    lane.timedTargetState = {
      schemaVersion: 1,
      sequenceId: SEQUENCE_ID,
      competitionId: COMPETITION_ID,
      laneId: LANE_ID,
      programId: 'P25_SIGHTING_PRECISION_240',
      programLabel: 'Sighting',
      purpose: 'SIGHTING',
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: 'precision',
      ruleReference: '8.7.6.4',
      phase: 'COMPLETE',
      signal: 'RED',
      shotWindowOpen: false,
      exposureIndex: null,
      exposureCount: 1,
      acceptedShotsInExposure: 0,
      loadAt: AT,
      attentionAt: AT,
      completesAt: '2026-09-03T00:04:07.300Z',
      nextLoadAllowedAt: AT,
      nextTransitionAt: null,
      terminalReason: null,
      enforcementMode: 'REQUIRED',
      publishedAt: AT,
      commandPause: {
        mode: 'REQUIRED',
        ruleReference: '8.7.6.4(d)',
        minimumSeconds: 60,
        unloadAt: null,
        officialName: null,
        nextLoadAllowedAt: null,
        blocked: true,
      },
    };
    const onRecord = vi.fn().mockResolvedValue(undefined);
    render(
      <TimedTargetControlPanel
        connected
        definition={competitionTypeFromRulePack(ISSF_2026_P25)}
        phase="MATCH"
        lanes={[lane]}
        disabled={false}
        onStart={vi.fn()}
        onCancel={vi.fn()}
        onRecordUnload={onRecord}
      />,
    );
    expect(screen.getByRole('button', { name: 'LOAD / run match series' })).toBeDisabled();
    const record = screen.getByRole('button', { name: 'Record UNLOAD (1 lanes)' });
    expect(record).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Official recording UNLOAD'), { target: { value: 'CRO' } });
    fireEvent.change(screen.getByLabelText('Actual UNLOAD time'), { target: { value: '2026-09-03T12:00:10.000' } });
    fireEvent.click(record);
    expect(onRecord).toHaveBeenCalledWith(
      SEQUENCE_ID,
      [LANE_ID],
      'CRO',
      new Date('2026-09-03T12:00:10.000').toISOString(),
    );
  });

  it('does not request external verification when actuation and feedback are both integrated', () => {
    const lane = createLane({
      laneId: LANE_ID,
      laneAlias: 'Lane 1',
      connection: { status: 'connected', deviceId: 'future-adapter' },
      appVersion: '1.0.0',
      capabilities: {
        competitionProtocolVersions: [1],
        rulePacks: [],
        targetIntegration: {
          schemaVersion: 1,
          timedTarget: { actuation: 'INTEGRATED', feedback: 'INTEGRATED' },
        },
      },
      publishedAt: AT,
    });

    render(
      <TimedTargetControlPanel
        connected
        definition={competitionTypeFromRulePack(ISSF_2026_P25)}
        phase="MATCH"
        lanes={[lane]}
        disabled={false}
        onStart={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByText('Integrated + feedback')).toBeInTheDocument();
    expect(screen.queryByText(/Operate and visually verify the external signal system/)).not.toBeInTheDocument();
  });
});
