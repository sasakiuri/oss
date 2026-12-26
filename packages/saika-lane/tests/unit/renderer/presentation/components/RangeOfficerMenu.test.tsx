// SPDX-License-Identifier: Apache-2.0

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RangeOfficerMenu } from '@/renderer/presentation/components/RangeOfficerMenu';
import { mqttService } from '@/renderer/services/mqttService';
import { mqttContract } from '@/shared/ipc/contracts/mqtt.contract';

import { serviceData } from '../../../../helpers/serviceData';

import {
  cleared,
  complaint,
  idleComplaint,
  idleMalfunction,
  idleRequest,
  malfunction,
  request,
  signalId,
} from './signalFixtures';

vi.mock('@/renderer/services/mqttService');
const mqtt = vi.mocked(mqttService);

const activeRequest = request();
const clearedRequest = request(cleared);

describe('RangeOfficerMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mqtt.getMqttStatus.mockResolvedValue(serviceData(mqttContract.procedures.getMqttStatus, { status: 'connected' }));
    mqtt.getRangeOfficerRequest.mockResolvedValue(idleRequest);
    mqtt.getQualificationMalfunctionSignal.mockResolvedValue(idleMalfunction);
    mqtt.getEstComplaintSignal.mockResolvedValue(idleComplaint);
    mqtt.requestRangeOfficer.mockImplementation(async () => {
      mqtt.getRangeOfficerRequest.mockResolvedValue(activeRequest);
      return activeRequest;
    });
    mqtt.clearRangeOfficerRequest.mockImplementation(async () => {
      mqtt.getRangeOfficerRequest.mockResolvedValue(clearedRequest);
      return clearedRequest;
    });
  });

  it('keeps report choices hidden until requested and returns keyboard focus after closing', async () => {
    const user = userEvent.setup();
    render(<RangeOfficerMenu />);
    const trigger = screen.getByRole('button', { name: 'Range Officer' });
    expect(screen.queryByRole('button', { name: 'Call RO' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    trigger.focus();
    await user.keyboard('{Enter}');
    const menu = screen.getByRole('dialog', { name: 'Range Officer' });
    expect(within(menu).getByRole('button', { name: 'Declare malfunction' })).toBeInTheDocument();
    expect(within(menu).getByRole('button', { name: 'EST complaint' })).toBeInTheDocument();
    await user.click(within(menu).getByRole('button', { name: 'Call RO' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Range Officer request' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(mqtt.requestRangeOfficer).not.toHaveBeenCalled();
  });

  it('retains a draft and active indication when the dialogs are closed, then clears by request identity', async () => {
    const user = userEvent.setup();
    render(<RangeOfficerMenu />);
    const openRequest = async () => {
      await user.click(screen.getByRole('button', { name: /^Range Officer/ }));
      await user.click(screen.getByRole('button', { name: /^Call RO/ }));
    };

    await openRequest();
    await user.type(screen.getByLabelText('Details (optional)'), 'Please check the equipment');
    await user.keyboard('{Escape}');
    await openRequest();
    expect(screen.getByLabelText('Details (optional)')).toHaveValue('Please check the equipment');
    await user.click(screen.getByRole('button', { name: 'Call Range Officer' }));
    await waitFor(() =>
      expect(mqtt.requestRangeOfficer).toHaveBeenCalledWith({
        category: 'ASSISTANCE',
        message: 'Please check the equipment',
      }),
    );
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Range Officer (active requests)' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Range Officer (active requests)' }));
    expect(screen.getByRole('button', { name: 'Call RO Active' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Call RO Active' }));
    await user.click(screen.getByRole('button', { name: 'Clear request' }));
    await waitFor(() => expect(mqtt.clearRangeOfficerRequest).toHaveBeenCalledWith({ requestId: signalId }));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Range Officer' })).toBeInTheDocument();
  });

  it('shows restored reports before opening and keeps the indication until all reports are cleared', async () => {
    mqtt.getRangeOfficerRequest.mockResolvedValue(activeRequest);
    mqtt.getQualificationMalfunctionSignal.mockResolvedValue(malfunction());
    mqtt.getEstComplaintSignal.mockResolvedValue(complaint());
    const user = userEvent.setup();
    render(<RangeOfficerMenu />);

    await user.click(await screen.findByRole('button', { name: 'Range Officer (active requests)' }));
    expect(screen.getByRole('button', { name: 'Call RO Active' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Declare malfunction Active' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'EST complaint Active' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Call RO Active' }));
    await user.click(screen.getByRole('button', { name: 'Clear request' }));
    await waitFor(() => expect(mqtt.clearRangeOfficerRequest).toHaveBeenCalled());
    await user.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Range Officer (active requests)' })).toBeInTheDocument();
  });
});
