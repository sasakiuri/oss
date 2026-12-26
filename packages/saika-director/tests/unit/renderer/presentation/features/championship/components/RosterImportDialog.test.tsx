// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RosterImportDialog } from '@/renderer/presentation/features/championship/components/RosterImportDialog';
import { championshipService } from '@/renderer/services';

import { fail, ok } from '../../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../../helpers/renderer/mockServices')).mockServices(),
);

const championship = vi.mocked(championshipService);
const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const PARTICIPANT_ID = '22222222-2222-4222-8222-222222222222';
const DIGEST = 'a'.repeat(64);
const CSV = 'externalRowId,playerName\nr-1,Alice';
const BASE64 = Buffer.from(CSV).toString('base64');

import type { RosterReviewRow } from '@/shared/ipc/contracts/championship.contract';
const addRow: RosterReviewRow = {
  externalRowId: 'r-1',
  participantId: null,
  playerName: 'Alice',
  action: 'ADD' as const,
  changes: [{ field: 'playerName', before: null, after: 'Alice' }],
  candidates: [{ id: PARTICIPANT_ID, playerName: 'Alice A.', affiliation: 'Club', externalRowId: null }],
};
const unchangedRow = { ...addRow, action: 'UNCHANGED' as const, changes: [], candidates: [] };

function renderDialog(onReload = vi.fn(async () => {}), onClose = vi.fn()) {
  render(<RosterImportDialog eventId={EVENT_ID} onClose={onClose} onReload={onReload} />);
  return { onReload, onClose };
}

function chooseFile() {
  fireEvent.change(screen.getByLabelText(/Roster file/), {
    target: { files: [new File([CSV], 'roster.csv', { type: 'text/csv' })] },
  });
}

describe('RosterImportDialog', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('previews the chosen file with its encoding, applies the reviewed rows and reloads the entries', async () => {
    championship.previewRosterImport.mockResolvedValue(ok({ digest: DIGEST, rows: [addRow] }));
    championship.applyRosterImport.mockResolvedValue({ success: true });
    const { onReload } = renderDialog();

    expect(screen.getByRole('button', { name: 'Preview CSV' })).toBeDisabled();
    chooseFile();
    fireEvent.change(screen.getByLabelText(/File encoding/), { target: { value: 'shift_jis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview CSV' }));

    expect(await screen.findByText('playerName · — → Alice')).toBeInTheDocument();
    expect(championship.previewRosterImport).toHaveBeenCalledExactlyOnceWith({
      eventId: EVENT_ID,
      source: { base64: BASE64, encoding: 'shift_jis' },
    });
    expect(screen.getByText(/Alice A\. · Club · Participant ID/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Apply reviewed rows' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Roster changes saved.');
    expect(championship.applyRosterImport).toHaveBeenCalledExactlyOnceWith({
      eventId: EVENT_ID,
      source: { base64: BASE64, encoding: 'shift_jis' },
      digest: DIGEST,
    });
    await waitFor(() => expect(onReload).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Apply reviewed rows' })).toBeNull();
  });

  it('offers no apply when the preview has no changes', async () => {
    championship.previewRosterImport.mockResolvedValue(ok({ digest: DIGEST, rows: [unchangedRow] }));
    renderDialog();
    chooseFile();
    fireEvent.click(screen.getByRole('button', { name: 'Preview CSV' }));

    expect(await screen.findByText('No roster changes.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply reviewed rows' })).toBeNull();
  });

  it('shows a failed preview and forgets the preview when the encoding changes', async () => {
    championship.previewRosterImport.mockResolvedValueOnce(fail('Missing playerName column'));
    renderDialog();
    chooseFile();
    fireEvent.click(screen.getByRole('button', { name: 'Preview CSV' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Missing playerName column');

    championship.previewRosterImport.mockResolvedValueOnce(ok({ digest: DIGEST, rows: [addRow] }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview CSV' }));
    expect(await screen.findByRole('button', { name: 'Apply reviewed rows' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.change(screen.getByLabelText(/File encoding/), { target: { value: 'auto' } });
    expect(screen.queryByRole('button', { name: 'Apply reviewed rows' })).toBeNull();
  });

  it('shows a failed apply and a failed reload as an error', async () => {
    championship.previewRosterImport.mockResolvedValue(ok({ digest: DIGEST, rows: [addRow] }));
    championship.applyRosterImport.mockResolvedValueOnce(fail('Roster changed'));
    const onReload = vi.fn(async () => {
      throw new Error('Reload failed');
    });
    renderDialog(onReload);
    chooseFile();
    fireEvent.click(screen.getByRole('button', { name: 'Preview CSV' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply reviewed rows' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Roster changed');
    expect(screen.queryByRole('button', { name: 'Apply reviewed rows' })).toBeNull();
    expect(onReload).not.toHaveBeenCalled();

    championship.applyRosterImport.mockResolvedValueOnce({ success: true });
    fireEvent.click(screen.getByRole('button', { name: 'Preview CSV' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Apply reviewed rows' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Reload failed'));
    expect(screen.getByRole('status')).toHaveTextContent('Roster changes saved.');
  });

  it('shows the import history of the event', async () => {
    championship.getRosterImportHistory.mockResolvedValueOnce(ok({ imports: [] }));
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Show import history' }));
    expect(await screen.findByText('No saved imports.')).toBeInTheDocument();
    expect(championship.getRosterImportHistory).toHaveBeenCalledExactlyOnceWith({ eventId: EVENT_ID });

    championship.getRosterImportHistory.mockResolvedValueOnce(
      ok({ imports: [{ recordedAt: '2026-12-16T10:00:00.000Z', rows: [addRow] }] }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show import history' }));
    expect(await screen.findByText('2026-12-16T10:00:00.000Z · 1 changed')).toBeInTheDocument();

    championship.getRosterImportHistory.mockResolvedValueOnce(fail('History unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Show import history' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('History unavailable');
    expect(screen.getByText('2026-12-16T10:00:00.000Z · 1 changed')).toBeInTheDocument();
  });

  it('keeps a rejected import history message when the rejection is a string', async () => {
    championship.getRosterImportHistory.mockRejectedValueOnce('History offline');
    renderDialog();
    const show = screen.getByRole('button', { name: 'Show import history' });
    fireEvent.click(show);
    expect(await screen.findByRole('alert')).toHaveTextContent('History offline');
    expect(show).toBeEnabled();
  });

  it('cannot be closed while a request runs', async () => {
    let answer!: (value: Awaited<ReturnType<typeof championship.getRosterImportHistory>>) => void;
    championship.getRosterImportHistory.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Show import history' }));
    expect(screen.getByRole('button', { name: 'Show import history' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
    expect(onClose).not.toHaveBeenCalled();

    answer(ok({ imports: [] }));
    await screen.findByText('No saved imports.');
    fireEvent.click(screen.getByRole('button', { name: 'Close modal' }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
