import { estBackupVerificationService } from '@/renderer/services';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { EstBackupSourcePrintScreen } from '@/renderer/presentation/features/print/EstBackupSourcePrintScreen';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { getSource } = vi.mocked(estBackupVerificationService, true);

const source = {
  id: 'source',
  eventId: 'event',
  fileName: 'memory.csv',
  sourceName: 'Memory export',
  recordsSha256: 'b'.repeat(64),
  importedAt: '2026-09-09T00:00:00Z',
  format: 'CSV',
  sha256: 'a'.repeat(64),
  sourceReference: 'Source reference',
  recordCount: 1,
  sizeBytes: 40,
  content: '<script>source text</script>',
  records: [{ key: '001', totalScore: 601.2, shotScores: [10.2, 9.8], seriesScores: [100.1] }],
};

describe('EST source printing', () => {
  it('prints acquired values without querying live scores and only includes original text when selected', async () => {
    getSource.mockResolvedValue(ok(source));
    const { container, rerender } = render(
      <EstBackupSourcePrintScreen config={{ type: 'est-backup-source-print', sourceId: 'source' }} />,
    );
    expect(await screen.findByText('001')).toBeVisible();
    expect(screen.getByText('601.2')).toBeVisible();
    expect(screen.getByText('1: 10.2')).toBeVisible();
    expect(screen.getByText('2: 9.8')).toBeVisible();
    expect(screen.getByText('1: 100.1')).toBeVisible();
    expect(screen.queryByText('<script>source text</script>')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include original source text' }));
    expect(screen.getByText('<script>source text</script>')).toBeVisible();
    expect(container.querySelector('script')).toBeNull();
    getSource.mockResolvedValue(fail('Integrity check failed'));
    rerender(<EstBackupSourcePrintScreen config={{ type: 'est-backup-source-print', sourceId: 'other' }} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Integrity check failed');
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
    expect(screen.queryByText('001')).toBeNull();
  });

  it('shows each load failure as its message, and a failure that is not an error as text', async () => {
    const config = { type: 'est-backup-source-print' as const, sourceId: 'source' };
    const { rerender } = render(<EstBackupSourcePrintScreen config={{ type: 'est-backup-source-print' }} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^No retained backup source was selected$/);

    getSource.mockResolvedValueOnce(fail('Source file is missing', 'NOT_FOUND'));
    rerender(<EstBackupSourcePrintScreen config={config} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Source file is missing$/);

    getSource.mockResolvedValueOnce(ok({ ...source, id: 'another' }));
    rerender(<EstBackupSourcePrintScreen config={{ ...config, sourceId: 'second' }} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The returned backup source does not match$/);

    getSource.mockRejectedValueOnce('offline');
    rerender(<EstBackupSourcePrintScreen config={{ ...config, sourceId: 'third' }} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^offline$/);
    expect(screen.getByRole('button', { name: 'Print' })).toBeDisabled();
  });
});
