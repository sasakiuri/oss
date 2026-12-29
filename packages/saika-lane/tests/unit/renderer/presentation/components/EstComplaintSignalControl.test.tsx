// SPDX-License-Identifier: Apache-2.0

import { identifyRulePack, ISSF_2026_AR60_FINAL } from '@sasakiuri/saika-rules';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EstComplaintSignalControl } from '@/renderer/presentation/components/EstComplaintSignalControl';
import { mqttService } from '@/renderer/services/mqttService';
import { mqttContract } from '@/shared/ipc/contracts/mqtt.contract';

import { serviceData } from '../../../../helpers/serviceData';

import { cleared, complaint, context as incidentContext, idleComplaint } from './signalFixtures';

vi.mock('@/renderer/services/mqttService');
const mqtt = vi.mocked(mqttService);

const activeContext = {
  ...incidentContext,
  timedTargetProgramId: 'rapid-4s',
  exposureIndex: 2,
  lastShot: {
    shotId: '55555555-5555-4555-8555-555555555555',
    shotNumberInSeries: 3,
    firedAt: '2026-09-04T00:00:00.000Z',
    receivedAt: '2026-09-04T00:00:00.100Z',
  },
} as const;

const activeState = complaint({
  issue: 'SHOT_VALUE',
  context: activeContext,
  message: 'Displayed value looks wrong',
  signalledAt: '2026-09-04T00:00:01.000Z',
});

describe('EstComplaintSignalControl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mqtt.getEstComplaintSignal.mockResolvedValue(idleComplaint);
    mqtt.getEstComplaintContext.mockResolvedValue(
      serviceData(mqttContract.procedures.getEstComplaintContext, activeContext),
    );
    mqtt.getMqttStatus.mockResolvedValue(serviceData(mqttContract.procedures.getMqttStatus, { status: 'connected' }));
    mqtt.declareEstComplaint.mockResolvedValue(activeState);
    mqtt.clearEstComplaintSignal.mockResolvedValue(complaint({ ...activeState, ...cleared }));
  });

  it('shows the Final-specific score-protest and missing-shot procedures before submission', async () => {
    const pack = ISSF_2026_AR60_FINAL;
    mqtt.getEstComplaintContext.mockResolvedValue(
      serviceData(mqttContract.procedures.getEstComplaintContext, {
        ...activeContext,
        rules: {
          round: pack.round,
          identity: identifyRulePack(pack),
          procedures: pack.capabilities.estComplaints!.procedures,
        },
      }),
    );
    render(<EstComplaintSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
    expect(await screen.findByText(/not permitted in Finals/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Complaint'), { target: { value: 'SHOT_NOT_REGISTERED' } });
    expect(await screen.findByText(/Final EST procedure/)).toBeInTheDocument();
    expect(screen.queryByText(/No repeat series/)).not.toBeInTheDocument();
    expect(mqtt.declareEstComplaint).not.toHaveBeenCalled();
  });

  it('sends only the complaint issue and observation while main captures trusted context', async () => {
    let complete!: (value: typeof activeState) => void;
    mqtt.declareEstComplaint.mockReturnValueOnce(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    render(<EstComplaintSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);

    fireEvent.change(await screen.findByLabelText('Complaint'), { target: { value: 'SHOT_NOT_REGISTERED' } });
    fireEvent.change(screen.getByLabelText('Observation (optional)'), {
      target: { value: ' Shot missing from display ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Raise EST complaint' }));

    await waitFor(() =>
      expect(mqtt.declareEstComplaint).toHaveBeenCalledWith({
        issue: 'SHOT_NOT_REGISTERED',
        message: 'Shot missing from display',
      }),
    );
    // The same label is a select option while the declaration is still pending.
    expect(screen.getByRole('button', { name: 'Raising…' })).toBeDisabled();
    complete(activeState);
    expect(await screen.findByRole('status')).toHaveTextContent('Displayed shot value');
    expect(screen.getByText(/does not decide whether the complaint is timely or valid/)).toBeInTheDocument();
  });

  it('shows the captured latest shot and clears only by signal identity', async () => {
    mqtt.getEstComplaintSignal.mockResolvedValue(activeState);
    render(<EstComplaintSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);

    expect(await screen.findByText(/#12 Test Athlete/)).toBeInTheDocument();
    expect(screen.getByText('3 / 5')).toBeInTheDocument();
    expect(screen.getByText(/#3 at/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear after official acknowledgement/ }));

    await waitFor(() => expect(mqtt.clearEstComplaintSignal).toHaveBeenCalledWith({ signalId: activeState.signalId }));
  });

  it.each([
    ['BEFORE_NEXT_SHOT', /before the next shot/i],
    ['AFTER_SERIES', /Continue the five-shot series/i],
  ] as const)(
    'keeps %s guidance consistent before and after a missing-shot complaint',
    async (notification, guidance) => {
      const context = {
        ...activeContext,
        missingShotProcedure: { notification, seriesRepeatAllowed: false as const, ruleReference: '8.10.3' },
      };
      mqtt.getEstComplaintContext.mockResolvedValue(
        serviceData(mqttContract.procedures.getEstComplaintContext, context),
      );
      mqtt.declareEstComplaint.mockResolvedValue(complaint({ ...activeState, issue: 'SHOT_NOT_REGISTERED', context }));
      render(<EstComplaintSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
      fireEvent.change(await screen.findByLabelText('Complaint'), { target: { value: 'SHOT_NOT_REGISTERED' } });

      expect(await screen.findByText(guidance)).toBeInTheDocument();
      expect(mqtt.declareEstComplaint).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Raise EST complaint' }));
      await screen.findByRole('button', { name: /Clear after official acknowledgement/ });
      expect(screen.getByText(guidance)).toBeInTheDocument();
      expect(screen.queryByText(/do not fire another shot unless instructed/i)).not.toBeInTheDocument();
      expect(screen.getByText(/including STOP and UNLOAD/)).toBeInTheDocument();
    },
  );

  it('allows a complaint when preview is unavailable and shows the freshly captured procedure', async () => {
    mqtt.getEstComplaintContext.mockRejectedValue(new Error('No active session'));
    mqtt.declareEstComplaint.mockResolvedValue(
      complaint({
        ...activeState,
        issue: 'SHOT_NOT_REGISTERED',
        context: {
          ...activeContext,
          missingShotProcedure: {
            notification: 'AFTER_SERIES',
            seriesRepeatAllowed: false as const,
            ruleReference: '8.10.3',
          },
        },
      }),
    );
    render(<EstComplaintSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('Complaint'), { target: { value: 'SHOT_NOT_REGISTERED' } });
    expect(await screen.findByText(/Confirm the procedure with the Range Officer/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Raise EST complaint' }));
    expect(await screen.findByText(/Continue the five-shot series/)).toBeInTheDocument();
  });
});
