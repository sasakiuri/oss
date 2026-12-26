// SPDX-License-Identifier: Apache-2.0

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { QualificationMalfunctionSignalControl } from '@/renderer/presentation/components/QualificationMalfunctionSignalControl';
import { mqttService } from '@/renderer/services/mqttService';
import { mqttContract } from '@/shared/ipc/contracts/mqtt.contract';

import { serviceData } from '../../../../helpers/serviceData';

import { cleared, context, idleMalfunction, malfunction } from './signalFixtures';

vi.mock('@/renderer/services/mqttService');
const mqtt = vi.mocked(mqttService);

const activeContext = {
  ...context,
  timedTargetProgramId: 'rapid-4s',
  exposureIndex: 2,
} as const;

const activeState = malfunction({
  context: activeContext,
  message: 'Possible failure to fire',
  signalledAt: '2026-09-04T00:00:00.000Z',
});

describe('QualificationMalfunctionSignalControl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mqtt.getQualificationMalfunctionSignal.mockResolvedValue(idleMalfunction);
    mqtt.getMqttStatus.mockResolvedValue(serviceData(mqttContract.procedures.getMqttStatus, { status: 'connected' }));
    mqtt.declareQualificationMalfunction.mockResolvedValue(activeState);
    mqtt.clearQualificationMalfunctionSignal.mockResolvedValue(malfunction({ ...activeState, ...cleared }));
  });

  it('sends only an optional observation while the main process captures trusted context', async () => {
    render(<QualificationMalfunctionSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);

    expect(await screen.findByText(/Keep the firearm pointed safely downrange/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Observation (optional)'), {
      target: { value: ' Possible failure to fire ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Declare possible malfunction' }));

    await waitFor(() =>
      expect(mqtt.declareQualificationMalfunction).toHaveBeenCalledWith({ message: 'Possible failure to fire' }),
    );
    expect(await screen.findByText('Official attention requested')).toBeInTheDocument();
    expect(screen.getByText(/does not stop firing, alter the timer, classify/)).toBeInTheDocument();
  });

  it('shows the captured audit snapshot and clears only by signal identity', async () => {
    mqtt.getQualificationMalfunctionSignal.mockResolvedValue(activeState);
    render(<QualificationMalfunctionSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);

    expect(await screen.findByText(/#12 Test Athlete/)).toBeInTheDocument();
    expect(screen.getByText('3 / 5')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear after official acknowledgement/ }));

    await waitFor(() =>
      expect(mqtt.clearQualificationMalfunctionSignal).toHaveBeenCalledWith({ signalId: activeState.signalId }),
    );
  });
});
