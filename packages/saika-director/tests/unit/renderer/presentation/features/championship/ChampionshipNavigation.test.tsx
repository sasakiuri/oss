// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ChampionshipScreen } from '@/renderer/presentation/features/championship/ChampionshipScreen';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { championshipService } from '@/renderer/services';
import type { ChampionshipDetailDto } from '@/shared/ipc/contracts';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
vi.mock('@/renderer/presentation/features/equipment-registry/EquipmentRegistryPanel', () => ({
  EquipmentRegistryPanel: () => null,
}));

vi.mock('@/renderer/presentation/features/est-championship-inspections/EstChampionshipInspectionPanel', () => ({
  EstChampionshipInspectionPanel: () => null,
}));

vi.mock('@/renderer/presentation/features/results-books/ResultsBookPanel', () => ({
  ResultsBookPanel: () => null,
}));
vi.mock('@/renderer/presentation/features/athlete-sanctions', () => ({
  AthleteSanctionsPanel: () => null,
}));
const championship = vi.mocked(championshipService);
const first = {
  id: crypto.randomUUID(),
  name: 'Rifle',
  eventType: 'BR60S',
  round: 'Qualification',
  sortOrder: 0,
} as const;
const second = {
  id: crypto.randomUUID(),
  name: 'Pistol',
  eventType: 'BP60',
  round: 'Qualification',
  sortOrder: 1,
} as const;
const meet: ChampionshipDetailDto = {
  id: crypto.randomUUID(),
  name: 'Spring open',
  date: '2026-08-27',
  venue: 'Tokyo',
  createdAt: '2026-08-27T00:00:00.000Z',
  events: [first, second],
};
const other = { ...meet, id: crypto.randomUUID(), name: 'Autumn open', events: [] };
async function openMeet() {
  render(<ChampionshipScreen />);
  fireEvent.click(await screen.findByRole('button', { name: /^Spring open/ }));
  await screen.findByRole('button', { name: 'Add event' });
}

describe('championship navigation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChampionshipStore.getState().reset();
    championship.getAll.mockResolvedValue(ok({ championships: [meet, other] }));
    championship.getDetail.mockImplementation(async ({ id }) => ok(id === other.id ? other : meet));
    championship.getCompetitionTypes.mockResolvedValue(ok({ types: [] }));
    championship.updateEvent.mockResolvedValue({ success: true });
  });

  it('submits the fields of the event selected for editing, even when another draft was open', async () => {
    await openMeet();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Rifle' }));
    fireEvent.change(screen.getByDisplayValue(first.name), { target: { value: 'Unsaved rifle name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Edit Pistol' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    expect(championship.updateEvent).toHaveBeenCalledWith({
      id: second.id,
      name: second.name,
      eventType: second.eventType,
    });
  });
  it('keeps the list open when an earlier load succeeds after the selected championship fails', async () => {
    let finish!: (result: ReturnType<typeof ok<ChampionshipDetailDto>>) => void;
    championship.getDetail
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      )
      .mockResolvedValueOnce(fail('No detail'));
    render(<ChampionshipScreen />);
    fireEvent.click(await screen.findByRole('button', { name: /^Spring open/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Autumn open/ }));
    await act(async () => finish(ok(meet)));
    expect(screen.getByRole('button', { name: /^Autumn open/ })).toBeInTheDocument();
    expect(useChampionshipStore.getState().selectedChampionship).toBeNull();
  });

  it('leaves an event draft behind when switching championships', async () => {
    await openMeet();
    fireEvent.click(screen.getByRole('button', { name: 'Edit Rifle' }));
    fireEvent.click(screen.getByRole('button', { name: 'Championships' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Autumn open/ }));
    await screen.findByRole('button', { name: 'Add event' });
    expect(screen.queryByDisplayValue(first.name)).not.toBeInTheDocument();
  });
});
