import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EquipmentRegistryPanel } from '@/renderer/presentation/features/equipment-registry/EquipmentRegistryPanel';
import { equipmentRegistryService } from '@/renderer/services';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', () => ({
  equipmentRegistryService: {
    getWorkspace: vi.fn(),
    saveEquipment: vi.fn(),
    recordCalibration: vi.fn(),
    recordInspection: vi.fn(),
    withdraw: vi.fn(),
  },
}));
describe('EquipmentRegistryPanel', () => {
  it('requires attribution and retains form input on a stale-record failure', async () => {
    const athleteId = '22222222-2222-4222-8222-222222222222';
    vi.mocked(equipmentRegistryService.getWorkspace).mockResolvedValue(
      ok({
        revision: 3,
        athletes: [{ id: athleteId, name: 'Athlete A', issfId: null }],
        equipment: [],
        entries: [],
        activeCalibrationIds: [],
      }),
    );
    vi.mocked(equipmentRegistryService.saveEquipment).mockResolvedValue(
      fail('Equipment records changed; reload before saving', 'COMMAND_ERROR'),
    );
    render(<EquipmentRegistryPanel championshipId="11111111-1111-4111-8111-111111111111" />);
    fireEvent.click(screen.getByText('Register or amend equipment'));
    await screen.findByRole('option', { name: 'Athlete A' });
    expect(screen.getByRole('button', { name: 'Register equipment' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Equipment official'), { target: { value: 'EC Official' } });
    fireEvent.change(screen.getByLabelText('Record statement / correction reason'), {
      target: { value: 'Registration from equipment card' },
    });
    fireEvent.change(screen.getByLabelText('Registered athlete'), { target: { value: athleteId } });
    fireEvent.change(screen.getByLabelText('Equipment description'), { target: { value: 'Air rifle' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register equipment' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Equipment records changed; reload before saving$/);
    expect(equipmentRegistryService.saveEquipment).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRevision: 3,
        officialName: 'EC Official',
        details: expect.objectContaining({ athleteIdentityId: athleteId, description: 'Air rifle' }),
      }),
    );
    expect(screen.getByLabelText('Equipment description')).toHaveValue('Air rifle');
  });

  it('shows a failed load and a failed reload as their messages', async () => {
    vi.mocked(equipmentRegistryService.getWorkspace).mockResolvedValueOnce(fail('Championship not found'));
    render(<EquipmentRegistryPanel championshipId="11111111-1111-4111-8111-111111111111" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Championship not found$/);
    vi.mocked(equipmentRegistryService.getWorkspace).mockResolvedValueOnce(fail('The register is unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Reload register' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^The register is unavailable$/));
    vi.mocked(equipmentRegistryService.getWorkspace).mockResolvedValueOnce(
      ok({ revision: 4, athletes: [], equipment: [], entries: [], activeCalibrationIds: [] }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Reload register' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

describe('EquipmentRegistryPanel sections', () => {
  const championshipId = '11111111-1111-4111-8111-111111111111';
  const athleteId = '22222222-2222-4222-8222-222222222222';
  const ids = {
    equipment: '33333333-3333-4333-8333-333333333333',
    record: '44444444-4444-4444-8444-444444444444',
    retired: '55555555-5555-4555-8555-555555555555',
    calibration: '66666666-6666-4666-8666-666666666666',
    oldCalibration: '77777777-7777-4777-8777-777777777777',
    inspection: '88888888-8888-4888-8888-888888888888',
    withdrawal: '99999999-9999-4999-8999-999999999999',
  };
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const details = {
    athleteIdentityId: athleteId,
    category: 'RIFLE' as const,
    description: 'Air rifle',
    manufacturer: 'Maker',
    serialNumber: 'S-1',
    calibre: '4.5',
    sealNumber: null,
    cardReference: 'Card 9',
    externalRegistrationReference: null,
    manufacturedOn: null,
    validUntil: null,
    retired: false,
  };
  const base = {
    championshipId,
    officialName: 'EC Official',
    statement: 'Checked',
    recordedAt: '2026-09-09T10:00:00Z',
  };
  const workspace = {
    revision: 5,
    athletes: [{ id: athleteId, name: 'Athlete A', issfId: 'ISSF-1' }],
    equipment: [
      {
        equipmentId: ids.equipment,
        recordId: ids.record,
        athleteName: 'Athlete A',
        details,
        currentInspectionId: ids.inspection,
        inspectionCount: 1,
        advisories: ['Seal missing'],
      },
      {
        equipmentId: ids.retired,
        recordId: ids.retired,
        athleteName: 'Athlete A',
        details: { ...details, description: 'Old jacket', category: 'JACKET' as const, retired: true },
        currentInspectionId: null,
        inspectionCount: 0,
        advisories: [],
      },
    ],
    entries: [
      {
        ...base,
        id: ids.record,
        kind: 'EQUIPMENT' as const,
        equipmentId: ids.equipment,
        athleteName: 'Athlete A',
        details,
      },
      {
        ...base,
        id: ids.calibration,
        kind: 'CALIBRATION' as const,
        testingDate: today,
        instrument: 'Gauge',
        reference: 'CAL-1',
      },
      {
        ...base,
        id: ids.oldCalibration,
        kind: 'CALIBRATION' as const,
        testingDate: '2026-01-01',
        instrument: 'Old gauge',
        reference: 'CAL-0',
      },
      {
        ...base,
        id: ids.inspection,
        kind: 'INSPECTION' as const,
        equipmentId: ids.equipment,
        equipmentRecordId: ids.record,
        testingDate: today,
        outcome: 'PASSED' as const,
        testedItems: 'Trigger weight',
        calibrationIds: [ids.calibration],
      },
      { ...base, id: ids.withdrawal, kind: 'WITHDRAWAL' as const, withdrawsId: ids.oldCalibration },
    ],
    activeCalibrationIds: [ids.calibration],
  };
  const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const scope = {
    championshipId,
    asOfDate: today,
    expectedRevision: 5,
    officialName: 'Jury',
    statement: 'Daily check',
  };

  it('lists equipment and history, and amends listed equipment in the registration form', async () => {
    vi.mocked(equipmentRegistryService.getWorkspace).mockReset().mockResolvedValue(ok(workspace));
    render(<EquipmentRegistryPanel championshipId={championshipId} />);
    expect(await screen.findByText('Athlete A: Air rifle', { selector: 'strong' })).toBeVisible();
    expect(screen.getByText('RIFLE · Serial: S-1 · Seal: — · Inspections: 1')).toBeVisible();
    expect(screen.getByText('Seal missing')).toBeVisible();
    expect(screen.getByText('Current inspection: PASSED (' + today + ')')).toBeVisible();
    expect(screen.getByText('Current inspection: None')).toBeVisible();
    expect(screen.getByText(/^CALIBRATION · EC Official · .* · WITHDRAWN$/)).toBeInTheDocument();
    expect(
      screen.getByText(today + ' · PASSED · Trigger weight · Athlete A: Air rifle (Serial: S-1, seal: —)'),
    ).toBeInTheDocument();
    expect(screen.getByText('Withdraws: CALIBRATION — 2026-09-09T10:00:00Z — Checked')).toBeInTheDocument();
    expect(
      screen.getByText('Athlete A · Air rifle · Maker · S-1 · 4.5 · Seal: · Card: Card 9 · External registration:'),
    ).toBeInTheDocument();
    const withdrawals = screen.getAllByRole('button', { name: 'Withdraw record' });
    expect(withdrawals).toHaveLength(2);
    expect(withdrawals[0]).toBeDisabled();
    const registration = screen.getByText('Register or amend equipment').closest('details')!;
    expect(registration.open).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Amend equipment' })[0]!);
    expect(registration.open).toBe(true);
    expect(screen.getByRole('button', { name: 'Save equipment amendment' })).toBeInTheDocument();
    expect(screen.getByLabelText('Registered athlete')).toBeDisabled();
    expect(screen.getByLabelText('Equipment description')).toHaveValue('Air rifle');
    expect(screen.getByLabelText('Serial number')).toHaveValue('S-1');
    fireEvent.click(screen.getByRole('button', { name: 'New equipment form' }));
    expect(screen.getByRole('button', { name: 'Register equipment' })).toBeInTheDocument();
    expect(screen.getByLabelText('Registered athlete')).toBeEnabled();
    expect(screen.getByLabelText('Equipment description')).toHaveValue('');
  });

  it('records calibration, an inspection with the chosen evidence of the testing date, and a withdrawal', async () => {
    vi.mocked(equipmentRegistryService.getWorkspace).mockReset().mockResolvedValue(ok(workspace));
    vi.mocked(equipmentRegistryService.recordCalibration).mockReset().mockResolvedValue(ok(workspace));
    vi.mocked(equipmentRegistryService.recordInspection).mockReset().mockResolvedValue(ok(workspace));
    vi.mocked(equipmentRegistryService.withdraw).mockReset().mockResolvedValue(ok(workspace));
    render(<EquipmentRegistryPanel championshipId={championshipId} />);
    await screen.findByText('Athlete A: Air rifle', { selector: 'strong' });
    enter('Equipment official', 'Jury');
    enter('Record statement / correction reason', 'Daily check');
    expect(screen.getByLabelText('Testing date at the venue')).toHaveValue(today);
    expect(screen.getByRole('option', { name: 'Athlete A: Air rifle' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Athlete A: Old jacket' })).toBeNull();
    expect(screen.queryByLabelText('Old gauge — CAL-0')).toBeNull();
    const evidence = screen.getByLabelText('Gauge — CAL-1');
    expect(screen.getByText(/No calibration selected/)).toBeInTheDocument();
    fireEvent.click(evidence);
    expect(screen.queryByText(/No calibration selected/)).toBeNull();
    enter('Testing instrument', 'Gauge 2');
    enter('Calibration evidence reference', 'CAL-2');
    fireEvent.click(screen.getByRole('button', { name: 'Record calibration' }));
    await waitFor(() =>
      expect(equipmentRegistryService.recordCalibration).toHaveBeenCalledWith({
        ...scope,
        testingDate: today,
        instrument: 'Gauge 2',
        reference: 'CAL-2',
      }),
    );
    enter('Equipment to inspect', ids.equipment);
    enter('Tests and measurements performed', 'Trigger weight');
    enter('Inspection outcome', 'FAILED');
    fireEvent.click(await screen.findByRole('button', { name: 'Record equipment inspection' }));
    await waitFor(() =>
      expect(equipmentRegistryService.recordInspection).toHaveBeenCalledWith({
        ...scope,
        equipmentId: ids.equipment,
        testingDate: today,
        outcome: 'FAILED',
        testedItems: 'Trigger weight',
        calibrationIds: [ids.calibration],
      }),
    );
    fireEvent.click((await screen.findAllByRole('button', { name: 'Withdraw record' }))[1]!);
    await waitFor(() =>
      expect(equipmentRegistryService.withdraw).toHaveBeenCalledWith({ ...scope, withdrawsId: ids.inspection }),
    );
    enter('Testing date at the venue', '2026-01-01');
    expect(screen.queryByLabelText('Gauge — CAL-1')).toBeNull();
    expect(screen.getByText(/No calibration selected/)).toBeInTheDocument();
    enter('Testing date at the venue', today);
    expect(screen.getByLabelText('Gauge — CAL-1')).not.toBeChecked();
  });
});
