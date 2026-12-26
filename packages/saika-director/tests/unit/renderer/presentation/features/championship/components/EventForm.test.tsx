// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EventForm } from '@/renderer/presentation/features/championship/components/EventForm';
import { championshipService } from '@/renderer/services';

import { fail, ok } from '../../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../../helpers/renderer/mockServices')).mockServices(),
);

const championship = vi.mocked(championshipService);
import type { CompetitionTypeDto, EventDto } from '@/shared/ipc/contracts/championship.contract';
const types: CompetitionTypeDto[] = [
  { id: 'AR60', name: 'Air Rifle 60', scoringPrecision: 1, totalSeries: 6, rulePackId: null },
  { id: 'AP60', name: 'Air Pistol 60', scoringPrecision: 0, totalSeries: 6, rulePackId: null },
];
const event: EventDto = {
  id: '11111111-1111-4111-8111-111111111111',
  round: 'Final',
  sortOrder: 0,
  name: 'Pistol Final',
  eventType: 'AP60',
};

function typeSelect() {
  return screen.getByLabelText('Type') as HTMLSelectElement;
}

describe('EventForm', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('lists the competition types, selects the first for a new event and submits the trimmed name', async () => {
    championship.getCompetitionTypes.mockResolvedValue(ok({ types }));
    const onSubmit = vi.fn();
    render(<EventForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'New event' })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: 'Air Pistol 60' })).toBeInTheDocument();
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Air Rifle 60',
      'Air Pistol 60',
    ]);
    expect(typeSelect().value).toBe('AR60');
    expect(championship.getCompetitionTypes).toHaveBeenCalledExactlyOnceWith();

    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Event name/), { target: { value: '  Rifle Qualification  ' } });
    fireEvent.change(typeSelect(), { target: { value: 'AP60' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ name: 'Rifle Qualification', eventType: 'AP60' });
  });

  it("keeps the edited event's type and name", async () => {
    championship.getCompetitionTypes.mockResolvedValue(ok({ types }));
    const onSubmit = vi.fn();
    render(<EventForm event={event} onSubmit={onSubmit} onCancel={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Edit event' })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: 'Air Rifle 60' })).toBeInTheDocument();
    expect(typeSelect().value).toBe('AP60');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ name: 'Pistol Final', eventType: 'AP60' });
  });

  it('offers no type and cannot add an event when the types cannot be read', async () => {
    championship.getCompetitionTypes.mockResolvedValue(fail('Unavailable'));
    const onSubmit = vi.fn();
    render(<EventForm onSubmit={onSubmit} onCancel={vi.fn()} />);
    await waitFor(() => expect(championship.getCompetitionTypes).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText(/Event name/), { target: { value: 'Rifle' } });
    expect(screen.queryAllByRole('option')).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
  });

  it('cancels without submitting', async () => {
    championship.getCompetitionTypes.mockResolvedValue(ok({ types }));
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(<EventForm onSubmit={onSubmit} onCancel={onCancel} />);
    await screen.findByRole('option', { name: 'Air Rifle 60' });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
