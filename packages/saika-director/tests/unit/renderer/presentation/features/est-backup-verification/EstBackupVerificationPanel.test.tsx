import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EstBackupVerificationPanel } from '@/renderer/presentation/features/est-backup-verification/EstBackupVerificationPanel';

import { retainedBackup } from '../../../../../helpers/renderer/estBackupSource';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

import { estBackupVerificationService } from '@/renderer/services';
import type { EstBackupVerificationRunDto } from '@/shared/ipc/contracts';
vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { list, captureRecords, verify, listSources, getSource, getCapture } = vi.mocked(estBackupVerificationService);

beforeEach(() => {
  getCapture.mockImplementation(async ({ eventId }: { eventId: string }) =>
    ok({
      eventId,
      runId: null,
      state: 'STOPPED',
      sourceLabel: null,
      intervalMilliseconds: null,
      snapshotMode: null,
      resumeOnStartup: false,
      canResume: false,
      checkedAt: null,
      capturedAt: null,
      retainedSourceCheckedAt: null,
      sourceId: null,
      error: null,
    }),
  );
});
const run = (id: string, extra: Partial<EstBackupVerificationRunDto> = {}): EstBackupVerificationRunDto => ({
  id,
  eventId: 'event',
  resultKind: 'INDIVIDUAL',
  keyType: 'START_NUMBER',
  sourceName: 'Printout ' + id,
  sourceReference: null,
  items: [],
  snapshotRevision: 'f'.repeat(64),
  interventionReviewStatement: null,
  verified: false,
  officialName: 'Jury',
  verifiedAt: '2026-09-09T10:00:00.000Z',
  ...extra,
});
describe('EST backup import preview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listSources.mockResolvedValue(ok([]));
  });
  it('keeps Final comparisons separate and submits Mixed Team identity and scope', async () => {
    list.mockResolvedValue(ok([]));
    verify.mockResolvedValue(ok(run('compared')));
    render(
      <EstBackupVerificationPanel eventId="event" resultScope="FINAL" initialKind="MIXED_TEAM" onClose={() => {}} />,
    );
    expect(screen.getByLabelText('Result kind')).toHaveValue('MIXED_TEAM');
    expect(screen.getByLabelText('Comparison key')).toHaveValue('TEAM_ID');
    expect(screen.queryByRole('option', { name: /^Team$/ })).toBeNull();
    fireEvent.change(screen.getByLabelText('Printout or independent-memory source'), {
      target: { value: 'Final target memory' },
    });
    fireEvent.change(screen.getByLabelText('RTS official'), { target: { value: 'Jury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare and retain' }));
    await waitFor(() =>
      expect(verify).toHaveBeenCalledWith(
        expect.objectContaining({
          resultScope: 'FINAL',
          resultKind: 'MIXED_TEAM',
          keyType: 'TEAM_ID',
          sourceName: 'Final target memory',
        }),
      ),
    );
  });
  it('sends explicit mappings, retains provenance only for unedited records, and requires a separate comparison action', async () => {
    list.mockResolvedValue(ok([]));
    captureRecords.mockResolvedValue(
      ok({
        status: 'IMPORTED',
        sourceId: 'retained-source',
        fileName: 'export.csv',
        sizeBytes: 30,
        sha256: 'a'.repeat(64),
        format: 'MAPPED_DELIMITED_V1',
        sourceName: 'export.csv',
        sourceReference: 'File hash and column mapping',
        records: [{ key: '001', rank: 1, totalScore: 630.1 }],
      }),
    );
    verify.mockResolvedValue(ok(run('compared')));
    render(<EstBackupVerificationPanel eventId="event" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('File layout'), { target: { value: 'MAPPED' } });
    fireEvent.change(screen.getByLabelText('Decimal separator'), { target: { value: ',' } });
    fireEvent.change(screen.getByLabelText('Rank column (optional)'), { target: { value: 'Place' } });
    fireEvent.click(screen.getByRole('button', { name: 'Import delimited file' }));
    const reference = screen.getByLabelText('Source reference / media identifier');
    await waitFor(() => expect(reference).toHaveValue('File hash and column mapping'));
    expect(captureRecords).toHaveBeenCalledWith({
      eventId: 'event',
      mapping: {
        delimiter: ';',
        decimalSeparator: ',',
        keyColumn: 'Bib',
        totalScoreColumn: 'Total',
        rankColumn: 'Place',
      },
    });
    expect(reference).toHaveAttribute('readonly');
    expect(verify).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('RTS official'), { target: { value: 'Jury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare and retain' }));
    await waitFor(() =>
      expect(verify).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceId: 'retained-source',
          sourceReference: 'File hash and column mapping',
          records: [{ key: '001', rank: 1, totalScore: 630.1 }],
        }),
      ),
    );
    fireEvent.change(screen.getByLabelText(/Backup records JSON/), {
      target: { value: '[{"key":"001","totalScore":629}]' },
    });
    expect(reference).toHaveValue('');
    expect(reference).not.toHaveAttribute('readonly');
  });

  it('shows failed comparisons and imports as their messages and other failures as fallback texts', async () => {
    list.mockResolvedValue(ok([]));
    verify.mockResolvedValueOnce(fail('The result list changed')).mockRejectedValueOnce('offline');
    captureRecords.mockResolvedValueOnce(fail('The file could not be read')).mockRejectedValueOnce('offline');
    render(<EstBackupVerificationPanel eventId="event" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Printout or independent-memory source'), {
      target: { value: 'Target memory' },
    });
    fireEvent.change(screen.getByLabelText('RTS official'), { target: { value: 'Jury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare and retain' }));
    expect(await screen.findByText('The result list changed')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Compare and retain' }));
    expect(await screen.findByText('Invalid backup input')).toBeVisible();
    expect(screen.queryByText('The result list changed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Import JSON / CSV' }));
    expect(await screen.findByText('The file could not be read')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Import JSON / CSV' }));
    expect(await screen.findByText('Failed to import the EST backup source')).toBeVisible();
  });

  it.each([
    ['a failed response', () => list.mockResolvedValue(fail('Backup ledger unavailable')), 'Backup ledger unavailable'],
    ['a rejected query', () => list.mockRejectedValue('offline'), 'Failed to load EST backup verifications'],
  ])('shows %s of the verification list in the panel error', async (_name, failList, message) => {
    failList();
    render(<EstBackupVerificationPanel eventId="event" onClose={() => {}} />);
    expect(await screen.findByText(message)).toBeVisible();
  });
});

describe('EST backup verification runs and sources', () => {
  const sourceId = '00000000-0000-4000-8000-000000000001';
  beforeEach(() => {
    vi.clearAllMocks();
    listSources.mockResolvedValue(ok([]));
  });

  it('lists the runs of its own scope newest first with their comparison details', async () => {
    list.mockResolvedValue(
      ok([
        run('older', {
          items: [
            {
              key: '101',
              interventionCount: 0,
              name: 'Athlete A',
              status: 'MATCH',
              officialRank: 1,
              backupRank: 1,
              officialTotalScore: 630.1,
              backupTotalScore: 630.1,
              detailChecks: [
                {
                  kind: 'SERIES',
                  status: 'MISMATCH',
                  required: true,
                  values: [
                    { position: 1, official: 105.1, backup: 105.1 },
                    { position: 2, official: 104.9, backup: null },
                  ],
                },
              ],
            },
            {
              key: '102',
              interventionCount: 0,
              name: 'Athlete B',
              status: 'MISSING',
              officialRank: 2,
              backupRank: null,
              officialTotalScore: 629,
              backupTotalScore: null,
            },
          ],
        }),
        run('final', { resultScope: 'FINAL' }),
        run('newer', { resultScope: 'QUALIFICATION', resultKind: 'TEAM', sourceReference: 'Memory card 2' }),
      ]),
    );
    render(<EstBackupVerificationPanel eventId="event" onClose={() => {}} />);
    expect(await screen.findByText('REVIEW REQUIRED · TEAM')).toBeVisible();
    const headings = screen.getAllByText(/^REVIEW REQUIRED · /).map((heading) => heading.textContent);
    expect(headings).toEqual(['REVIEW REQUIRED · TEAM', 'REVIEW REQUIRED · INDIVIDUAL']);
    expect(screen.queryByText(/Printout final/)).toBeNull();
    expect(screen.getByText('Memory card 2')).toBeVisible();
    expect(screen.getByText('1/2 official subjects match · Printout older')).toBeInTheDocument();
    expect(screen.getByText('Athlete A (101): MATCH')).toBeInTheDocument();
    expect(screen.getByText('Total: 629 / Missing · Rank: 2 / -')).toBeInTheDocument();
    expect(screen.getByText('Historical aggregate comparison; no detail checks recorded.')).toBeInTheDocument();
    expect(screen.getByText('SERIES: MISMATCH (required)')).toBeInTheDocument();
    expect(screen.getByText('Missing').closest('tr')).toHaveClass('text-vscode-warning');
    expect(screen.getAllByText('105.1')[0]!.closest('tr')!.className).toBe('');
  });

  it('uses retained source records, clears the error, and sends the source with the next comparison', async () => {
    list.mockResolvedValue(ok([]));
    const { summary, source } = retainedBackup(sourceId, 'memory.json', '2026-09-09T09:00:00.000Z');
    listSources.mockResolvedValue(ok([summary]));
    getSource.mockResolvedValue(ok(source));
    verify.mockResolvedValueOnce(fail('The result list changed')).mockResolvedValueOnce(ok(run('compared')));
    render(<EstBackupVerificationPanel eventId="event" onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Printout or independent-memory source'), { target: { value: 'Printout' } });
    fireEvent.change(screen.getByLabelText('RTS official'), { target: { value: 'Jury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare and retain' }));
    expect(await screen.findByText('The result list changed')).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: 'Use source records' }));
    await waitFor(() => expect(screen.queryByText('The result list changed')).toBeNull());
    expect(screen.getByLabelText('Printout or independent-memory source')).toHaveValue('Retained memory');
    expect(screen.getByLabelText('Source reference / media identifier')).toHaveAttribute('readonly');
    expect(screen.getByLabelText(/Backup records JSON/)).toHaveValue(
      JSON.stringify([{ key: '7', totalScore: 600 }], null, 2),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Compare and retain' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(verify).toHaveBeenLastCalledWith({
      eventId: 'event',
      resultScope: 'QUALIFICATION',
      resultKind: 'INDIVIDUAL',
      keyType: 'START_NUMBER',
      sourceName: 'Retained memory',
      records: [{ key: '7', totalScore: 600 }],
      detailRequirement: 'AVAILABLE',
      sourceId,
      sourceReference: 'SHA-256 retained',
      officialName: 'Jury',
    });
  });

  it('keeps the draft when an import is cancelled and resets the key type with the result kind', async () => {
    list.mockResolvedValue(ok([]));
    captureRecords.mockResolvedValue(ok({ status: 'CANCELLED' }));
    render(<EstBackupVerificationPanel eventId="event" onClose={() => {}} />);
    const records = screen.getByLabelText(/Backup records JSON/);
    const initial = (records as HTMLTextAreaElement).value;
    fireEvent.click(screen.getByRole('button', { name: 'Import JSON / CSV' }));
    expect(screen.getByRole('button', { name: 'Importing...' })).toBeDisabled();
    expect(await screen.findByRole('button', { name: 'Import JSON / CSV' })).toBeEnabled();
    expect(captureRecords).toHaveBeenCalledWith({ eventId: 'event' });
    expect(records).toHaveValue(initial);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByLabelText('Comparison key'), { target: { value: 'ISSF_ID' } });
    fireEvent.change(screen.getByLabelText('Result kind'), { target: { value: 'TEAM' } });
    expect(screen.getByLabelText('Comparison key')).toHaveValue('TEAM_ID');
    fireEvent.change(screen.getByLabelText('Result kind'), { target: { value: 'INDIVIDUAL' } });
    expect(screen.getByLabelText('Comparison key')).toHaveValue('START_NUMBER');
    fireEvent.change(screen.getByLabelText(/Backup records JSON/), { target: { value: '[' } });
    fireEvent.change(screen.getByLabelText('Printout or independent-memory source'), { target: { value: 'Printout' } });
    fireEvent.change(screen.getByLabelText('RTS official'), { target: { value: 'Jury' } });
    fireEvent.click(screen.getByRole('button', { name: 'Compare and retain' }));
    const parseError = (() => {
      try {
        JSON.parse('[');
        return '';
      } catch (caught) {
        return (caught as Error).message;
      }
    })();
    expect(await screen.findByText(parseError)).toBeVisible();
    expect(verify).not.toHaveBeenCalled();
  });
});
