// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TimingProfilesPanel } from '@/renderer/presentation/components/settings/TimingProfilesPanel';
import { timedTargetService } from '@/renderer/services/timedTargetService';
import { timedTargetContract } from '@/shared/ipc/contracts/timedTarget.contract';
import type { TimingProfileStatus } from '@/shared/ipc/contracts/timingProfiles.schema';

import { serviceData } from '../../../../../helpers/serviceData';

vi.mock('@/renderer/services/timedTargetService', () => ({
  timedTargetService: {
    getTimingProfiles: vi.fn(),
    saveTimingProfile: vi.fn(),
    analyzeMeasurements: vi.fn(),
    applyTimingProfile: vi.fn(),
    recordTimingInstallation: vi.fn(),
  },
}));
const profileId = 'bc6728d6-429c-43ed-9d0e-1932ba0af8ab';
const measured = { mode: 'BOUNDED' as const, maximumReceiptDelayMilliseconds: 180, clockUncertaintyMilliseconds: 8 };
const status: TimingProfileStatus = {
  revision: 'a'.repeat(64),
  connectionLabel: 'Target on COM3',
  state: 'MANUAL',
  issue: null,
  settings: measured,
  applications: [],
  activeApplicationId: null,
  profiles: [
    {
      id: profileId,
      name: 'Measured target',
      installationReference: 'Serial-1 and cable A',
      measurementReference: 'Log M-001',
      measuredBy: 'Technician',
      measuredAt: '2026-09-08T00:00:00Z',
      recordedAt: '2026-09-08T00:00:00Z',
      settings: measured,
      connectionRevision: 'b'.repeat(64),
      connectionLabel: 'Target on COM3',
    },
  ],
};
describe('TimingProfilesPanel', () => {
  it('records a configuration change separately and shows when measured bounds require review', async () => {
    vi.mocked(timedTargetService.getTimingProfiles).mockResolvedValue(
      serviceData(timedTargetContract.procedures.getTimingProfiles, status),
    );
    const settings = { ...measured, maximumReceiptDelayMilliseconds: null, clockUncertaintyMilliseconds: null };
    vi.mocked(timedTargetService.recordTimingInstallation).mockResolvedValue(
      serviceData(timedTargetContract.procedures.recordTimingInstallation, {
        ...status,
        settings,
        state: 'REVIEW_REQUIRED',
        issue: 'The installation record changed',
      }),
    );
    const onApplied = vi.fn();
    render(<TimingProfilesPanel settings={measured} onApplied={onApplied} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load measured timing profiles' }));
    await screen.findByLabelText('Timing official');
    fireEvent.click(screen.getByText('Record an equipment or clock setup change'));
    fireEvent.change(screen.getByLabelText('Timing official'), { target: { value: 'Officer' } });
    fireEvent.change(screen.getByLabelText('Current equipment and clock configuration'), {
      target: { value: 'Firmware 2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record changed installation' }));
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith(settings));
    expect(timedTargetService.recordTimingInstallation).toHaveBeenCalledWith({
      expectedRevision: status.revision,
      description: 'Firmware 2',
      officialName: 'Officer',
    });
    expect(screen.getByText(/Timing mode: REVIEW REQUIRED/)).toBeVisible();
  });
  it('shows measured evidence and requires installation confirmation before applying the selected settings', async () => {
    vi.mocked(timedTargetService.getTimingProfiles).mockResolvedValue(
      serviceData(timedTargetContract.procedures.getTimingProfiles, status),
    );
    vi.mocked(timedTargetService.applyTimingProfile).mockResolvedValue(
      serviceData(timedTargetContract.procedures.applyTimingProfile, { ...status, state: 'ACTIVE' }),
    );
    const onApplied = vi.fn();
    render(<TimingProfilesPanel settings={measured} onApplied={onApplied} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load measured timing profiles' }));
    fireEvent.change(await screen.findByLabelText('Timing profile'), { target: { value: profileId } });
    expect(screen.getByText('Evidence: Log M-001')).toBeVisible();
    const apply = screen.getByRole('button', { name: 'Apply selected timing profile' });
    fireEvent.change(screen.getByLabelText('Timing official'), { target: { value: 'Officer' } });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirmed/ }));
    fireEvent.click(apply);
    await waitFor(() =>
      expect(timedTargetService.applyTimingProfile).toHaveBeenCalledWith({
        profileId: profileId,
        expectedRevision: status.revision,
        installationConfirmed: true,
        officialName: 'Officer',
      }),
    );
    expect(await screen.findByText('Measured timing profile applied.')).toBeVisible();
    expect(onApplied).toHaveBeenCalledWith(measured);
  });
});

const analysis = {
  algorithm: 'SAMPLE_MAXIMUM_WITH_UNCERTAINTY_V1' as const,
  sourceName: 'capture.json',
  sourceSha256: 'c'.repeat(64),
  receiptSamples: 1,
  clockSamples: 0,
  settings: { ...measured, maximumReceiptDelayMilliseconds: 18, clockUncertaintyMilliseconds: null },
};
const sample = '[{"kind":"RECEIPT_DELAY","valueMilliseconds":12,"uncertaintyMilliseconds":1}]';
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
async function startAnalysis() {
  vi.mocked(timedTargetService.getTimingProfiles).mockResolvedValue(
    serviceData(timedTargetContract.procedures.getTimingProfiles, status),
  );
  vi.mocked(timedTargetService.saveTimingProfile).mockResolvedValue(
    serviceData(timedTargetContract.procedures.saveTimingProfile, status),
  );
  const applied = vi.fn();
  render(<TimingProfilesPanel settings={measured} onApplied={applied} />);
  fireEvent.click(screen.getByRole('button', { name: 'Load measured timing profiles' }));
  fireEvent.click(await screen.findByText('Save a new measured profile'));
  change('Timing official', 'Officer');
  change('Profile name', 'Profile');
  change('Installation and clock setup', 'Clock 1');
  change('Measurement evidence reference', 'Log 1');
  change('Measurement time', '2026-09-08T09:00');
  change('Profile bounds source', 'MEASUREMENTS');
  change('Measurement source name', analysis.sourceName);
  change('Measurement samples (JSON)', sample);
  change('Reception delay margin (ms)', '5');
  change('Clock uncertainty margin (ms)', '0');
  const save = screen.getByRole('button', { name: 'Save timing measurement' });
  expect(save).toBeDisabled();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Analyze timing measurements' }));
  });
  return { save, applied };
}
async function analyzed() {
  vi.mocked(timedTargetService.analyzeMeasurements).mockResolvedValue(
    serviceData(timedTargetContract.procedures.analyzeMeasurements, analysis),
  );
  const view = await startAnalysis();
  await waitFor(() => expect(view.save).toBeEnabled());
  expect(screen.getByText(/Calculated delay: 18 ms/)).toBeVisible();
  return view;
}

it('saves the displayed measurement with its source and margins without applying it', async () => {
  const { save, applied } = await analyzed();
  fireEvent.click(save);
  expect(await screen.findByText(/Measurement saved/)).toBeVisible();
  expect(timedTargetService.saveTimingProfile).toHaveBeenCalledWith({
    id: expect.any(String),
    expectedRevision: status.revision,
    name: 'Profile',
    installationReference: 'Clock 1',
    measurementReference: 'Log 1',
    measuredBy: 'Officer',
    measuredAt: new Date('2026-09-08T09:00').toISOString(),
    settings: analysis.settings,
    measurements: {
      sourceName: 'capture.json',
      content: sample,
      receiptMarginMilliseconds: 5,
      clockMarginMilliseconds: 0,
    },
  });
  expect(applied).not.toHaveBeenCalled();
});
it.each([
  'Measurement source name',
  'Measurement samples (JSON)',
  'Reception delay margin (ms)',
  'Clock uncertainty margin (ms)',
])('invalidates both preview and save on editing %s', async (label) => {
  const { save } = await analyzed();
  change(label, '7');
  expect(screen.queryByText(/Calculated delay:/)).not.toBeInTheDocument();
  expect(save).toBeDisabled();
});
it('invalidates the measured bounds when an import fails', async () => {
  const { save } = await analyzed();
  const file = new File(['x'.repeat(262145)], 'large.json');
  fireEvent.change(screen.getByLabelText('Measurement JSON file'), { target: { files: [file] } });
  expect(await screen.findByText(/Measurement files must not exceed/)).toBeVisible();
  expect(save).toBeDisabled();
  expect(screen.queryByText(/Calculated delay:/)).not.toBeInTheDocument();
});
it('ignores a late analysis when saving entered settings', async () => {
  let finish!: (value: Awaited<ReturnType<typeof timedTargetService.analyzeMeasurements>>) => void;
  vi.mocked(timedTargetService.analyzeMeasurements).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const { save } = await startAnalysis();
  change('Profile bounds source', 'ENTERED');
  await act(async () => finish(serviceData(timedTargetContract.procedures.analyzeMeasurements, analysis)));
  fireEvent.click(save);
  expect(await screen.findByText(/Measurement saved/)).toBeVisible();
  const input = vi.mocked(timedTargetService.saveTimingProfile).mock.lastCall![0];
  expect(input.settings).toEqual(measured);
  expect(input).not.toHaveProperty('measurements');
  change('Profile bounds source', 'MEASUREMENTS');
  expect(save).toBeDisabled();
});
