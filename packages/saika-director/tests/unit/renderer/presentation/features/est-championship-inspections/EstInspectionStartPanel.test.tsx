import { championshipService, estChampionshipInspectionsService } from '@/renderer/services';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { getAll } = vi.mocked(championshipService, true);
const { get, getStartSettings, setStartSettings } = vi.mocked(estChampionshipInspectionsService, true);

import { EstInspectionStartPanel } from '@/renderer/presentation/features/est-championship-inspections/EstInspectionStartPanel';
import { ok, fail } from '../../../../../helpers/renderer/serviceResponses';

const settings = {
  competitionId: 'competition',
  championshipId: 'championship',
  mode: 'ADVISORY' as const,
  laneTargets: [],
};
import type { EstChampionshipInspectionAssessmentDto } from '@/shared/ipc/contracts/estChampionshipInspections.contract';

const createdAt = '2026-09-09T00:00:00Z';
function assessment(targetIdentifiers: string[] = []): EstChampionshipInspectionAssessmentDto {
  return {
    ready: true,
    ruleReference: 'ISSF 6.3.2.8',
    plan: {
      id: 'plan',
      championshipId: 'championship',
      versionNumber: 1,
      targetIdentifiers,
      methodStatement: 'Target calibration',
      createdBy: 'Official',
      createdAt,
    },
    targets: targetIdentifiers.map((targetIdentifier) => ({ targetIdentifier, status: 'PASSED', latestEntry: null })),
    history: [],
  };
}

function renderPanel() {
  render(<EstInspectionStartPanel competitionId="competition" lanes={[{ laneId: 'lane', label: 'Lane A' }]} />);
}

describe('EstInspectionStartPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getAll.mockResolvedValue(
      ok({
        championships: [{ id: 'championship', name: 'Championship', date: '2026-09-09', venue: 'Range', createdAt }],
      }),
    );
    getStartSettings.mockResolvedValue(ok(settings));
    get.mockResolvedValue(ok(assessment()));
  });

  it('shows a failed settings load with the Error prefix and renders no form', async () => {
    getStartSettings.mockResolvedValue(fail('Settings unavailable'));
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Error: Settings unavailable$/);
    expect(screen.queryByLabelText('Inspection policy')).toBeNull();
  });

  it('shows a failed championship load with the Error prefix and renders no form', async () => {
    getAll.mockResolvedValue(fail('Championships unavailable'));
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Error: Championships unavailable$/);
    expect(screen.queryByLabelText('Inspection policy')).toBeNull();
  });

  it('shows a failed inspection load with the Error prefix and keeps the form', async () => {
    get.mockResolvedValue(fail('Inspection unavailable'));
    renderPanel();
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Error: Inspection unavailable$/);
    expect(screen.getByLabelText('Inspection policy')).toBeInTheDocument();
    expect(screen.getByText('Loading inspection…')).toBeInTheDocument();
  });

  it('shows a failed save as its message and does not report the policy as saved', async () => {
    setStartSettings.mockResolvedValue(fail('Plan is stale'));
    renderPanel();
    await screen.findByText('Plan 1 · all targets passed');
    fireEvent.click(screen.getByRole('button', { name: 'Save inspection start policy' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Plan is stale$/);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByLabelText('Inspection policy')).toHaveValue('ADVISORY');
  });

  it('saves multiple physical targets for one Lane and the chosen enforcement mode', async () => {
    get.mockResolvedValue(ok(assessment(['EST-1', 'EST-2'])));
    setStartSettings.mockImplementation(async (data) => ({ success: true, data }));
    render(<EstInspectionStartPanel competitionId="competition" lanes={[{ laneId: 'lane', label: 'Lane A' }]} />);
    const targets = (await screen.findByLabelText('Targets · Lane A')) as HTMLSelectElement;
    for (const option of Array.from(targets.options)) option.selected = true;
    fireEvent.change(targets);
    fireEvent.change(screen.getByLabelText('Inspection policy'), { target: { value: 'REQUIRED' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save inspection start policy' }));
    await waitFor(() =>
      expect(setStartSettings).toHaveBeenCalledWith({
        competitionId: 'competition',
        championshipId: 'championship',
        mode: 'REQUIRED',
        laneTargets: [{ laneId: 'lane', targetIdentifiers: ['EST-1', 'EST-2'] }],
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('policy saved');
  });

  it('reloads the stored policy on a refresh signal and keeps the inspection shown meanwhile', async () => {
    const lanes = [{ laneId: 'lane', label: 'Lane A' }];
    const { rerender } = render(
      <EstInspectionStartPanel competitionId="competition" lanes={lanes} refreshSignal={0} />,
    );
    await screen.findByText('Plan 1 · all targets passed');
    getStartSettings.mockResolvedValue(ok({ ...settings, mode: 'REQUIRED' }));

    rerender(<EstInspectionStartPanel competitionId="competition" lanes={lanes} refreshSignal={1} />);

    expect(screen.getByText('Plan 1 · all targets passed')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText('Inspection policy')).toHaveValue('REQUIRED'));
    expect(getStartSettings).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
