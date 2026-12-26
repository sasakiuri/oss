// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FiringPointAssignmentEditor } from '@/renderer/presentation/features/championship/components/FiringPointAssignmentEditor';
import { useCompetitionControlStore } from '@/renderer/presentation/stores/domain/competitionControl.store';
import { useNavigationStore } from '@/renderer/presentation/stores/ui/navigation.store';

vi.mock('@/renderer/presentation/features/start-lists/StartListPanel', () => ({
  StartListPanel: ({ sourceDirty }: { sourceDirty: boolean }) => (sourceDirty ? <p>Unsaved grid</p> : null),
}));

const participants = ['Alex', 'Jamie', 'Sam'].map((playerName, sortOrder) => ({
  id: crypto.randomUUID(),
  playerName,
  sortOrder,
  affiliation: '',
  logoPath: null,
}));
const saved = {
  id: crypto.randomUUID(),
  relayNumber: 1,
  firingPointNumber: 2,
  participantId: participants[1]!.id,
};
const props = { assignments: [saved], participants, competitionTypeId: 'BR60S' };

describe('local assignment preview', () => {
  afterEach(() => {
    useCompetitionControlStore.getState().reset();
    useNavigationStore.getState().setActiveScreen('control');
  });

  it('opens single-operator control only after the event has a saved grid', async () => {
    useNavigationStore.getState().setActiveScreen('tournament');
    const onSave = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      <FiringPointAssignmentEditor {...props} eventId="event" assignments={[]} onSave={onSave} />,
    );
    const launch = screen.getByRole('button', { name: 'Open single-operator control' });
    expect(launch).toBeDisabled();
    rerender(<FiringPointAssignmentEditor {...props} eventId="event" onSave={onSave} />);
    expect(launch).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty points' }));
    expect(screen.getByText('Unsaved grid')).toBeInTheDocument();
    expect(launch).toBeDisabled();
    expect(useCompetitionControlStore.getState().singleOperator).toBe(false);
    expect(useNavigationStore.getState().activeScreen).toBe('tournament');

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(launch).toBeDisabled();
    await waitFor(() => expect(launch).toBeEnabled());
    expect(screen.queryByText('Unsaved grid')).not.toBeInTheDocument();
    fireEvent.click(launch);
    expect(useCompetitionControlStore.getState().singleOperator).toBe(true);
    expect(useNavigationStore.getState().activeScreen).toBe('control');
    expect(onSave).toHaveBeenCalledOnce();
  });

  it('makes limited capacity visible, previews changes, and can restore a clean grid without saving', () => {
    const onSave = vi.fn();
    render(<FiringPointAssignmentEditor {...props} onSave={onSave} />);
    const table = within(screen.getByRole('table'));
    expect(screen.getByRole('status')).toHaveTextContent('Short by 1');
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty points' }));
    expect(screen.getByRole('status')).toHaveTextContent('Preview');
    expect(table.getByText('Alex')).toHaveTextContent('New');
    expect(table.getByText('Jamie')).toBeInTheDocument();
    expect(table.queryByText('Sam')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Undo fill' }));
    expect(table.queryByText('Alex')).not.toBeInTheDocument();
    expect(table.getByText('Jamie')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps an earlier resize through undo, retains failed saves and submits the reviewed rows only on Save', async () => {
    const onSave = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<FiringPointAssignmentEditor {...props} competitionTypeId="AR60" onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Increase Relays:' }));
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty points' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo fill' }));
    expect(screen.getByText('Relay 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty points' }));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Undo fill' })).toBeEnabled());
    expect(onSave).toHaveBeenCalledWith([
      { relayNumber: 1, firingPointNumber: 1, participantId: participants[0]!.id },
      { relayNumber: 1, firingPointNumber: 2, participantId: participants[1]!.id },
      { relayNumber: 2, firingPointNumber: 1, participantId: participants[2]!.id },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Fill empty points' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(onSave).toHaveBeenCalledTimes(2);
  });

  it('retires undo after a manual change and preserves drag and drop swaps', async () => {
    const onSave = vi.fn().mockResolvedValue(true);
    render(<FiringPointAssignmentEditor {...props} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty points' }));
    const table = within(screen.getByRole('table'));
    const dataTransfer = { setData: vi.fn(), getData: () => participants[0]!.id, dropEffect: '' };
    fireEvent.dragStart(table.getByText('Alex'), { dataTransfer });
    fireEvent.dragEnter(table.getByText('Jamie'), { dataTransfer });
    fireEvent.dragOver(table.getByText('Jamie'), { dataTransfer });
    expect(dataTransfer.dropEffect).toBe('move');
    fireEvent.dragLeave(table.getByText('Jamie'), { dataTransfer });
    fireEvent.drop(table.getByText('Jamie'), { dataTransfer });
    expect(screen.queryByRole('button', { name: 'Undo fill' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument());
    expect(onSave).toHaveBeenCalledWith([
      { relayNumber: 1, firingPointNumber: 1, participantId: participants[1]!.id },
      { relayNumber: 1, firingPointNumber: 2, participantId: participants[0]!.id },
    ]);
  });

  it('ignores stale drag data without removing the preview or displacing an athlete', () => {
    render(<FiringPointAssignmentEditor {...props} onSave={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty points' }));
    const table = within(screen.getByRole('table'));
    const dataTransfer = { setData: vi.fn(), getData: () => participants[2]!.id };
    fireEvent.dragStart(table.getByText('Alex'), { dataTransfer });
    fireEvent.drop(table.getByText('Jamie'), { dataTransfer });
    fireEvent.dragEnd(table.getByText('Alex'), { dataTransfer });
    expect(table.getByText('Jamie')).toBeInTheDocument();
    expect(table.queryByText('Sam')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo fill' })).toBeEnabled();
  });

  it('alerts the operator to an assigned non-starter without removing the existing placement', () => {
    const entries = participants.map((participant) => ({
      ...participant,
      entryStatus: participant.id === saved.participantId ? ('DNS' as const) : ('COMPETING' as const),
    }));
    render(<FiringPointAssignmentEditor {...props} participants={entries} onSave={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty points' }));
    expect(screen.getByRole('status')).toHaveTextContent('Review existing assignments for non-starters (Jamie)');
    expect(within(screen.getByRole('table')).getByText('Jamie')).not.toHaveTextContent('New');
  });

  it('prevents a stale preview from replacing assignments received after editing began', () => {
    const onSave = vi.fn();
    const { rerender } = render(<FiringPointAssignmentEditor {...props} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Fill empty points' }));
    const newer = [{ ...saved, participantId: participants[2]!.id }];
    rerender(<FiringPointAssignmentEditor {...props} assignments={newer} onSave={onSave} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Saved assignments changed');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard edits and load saved grid' }));
    expect(within(screen.getByRole('table')).getByText('Sam')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });

  it.each(['ARMIX30', 'BR60S_FINAL', 'R3P60_ELIMINATION', 'CUSTOM'])('keeps the manual grid for %s', (type) => {
    render(<FiringPointAssignmentEditor {...props} competitionTypeId={type} onSave={vi.fn()} />);
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Fill empty points' })).not.toBeInTheDocument();
  });
});
