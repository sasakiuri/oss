// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from 'vitest';

import { OperationalArchiveService } from '@/main/modules/operational-archives/application/OperationalArchiveService';
import { CompetitionEvidenceBundleBuilder } from '@/main/modules/operational-archives/domain/CompetitionEvidenceBundle';

it('consumes an inspection even if staging fails and requires a fresh inspection to retry', async () => {
  const inspection = {
    path: '/copies/backup.db',
    fileName: 'backup.db',
    sizeBytes: 4096,
    sha256: 'a'.repeat(64),
    schemaVersion: 42,
    championshipCount: 1,
    integrityOk: true,
    inspectedAt: '2026-11-16T09:00:00.000Z',
  };
  const pending = {
    sourceFileName: inspection.fileName,
    stagedSha256: inspection.sha256,
    schemaVersion: 42,
    stagedAt: '2026-11-16T09:02:00.000Z',
    recoveryCopyWillBeCreated: true as const,
  };
  const stageRestore = vi.fn().mockRejectedValueOnce(new Error('Disk full')).mockResolvedValue(pending);
  const service = new OperationalArchiveService(
    { championship: vi.fn() },
    { collect: vi.fn() },
    new CompetitionEvidenceBundleBuilder('1.0.0'),
    {
      chooseEvidenceDestination: vi.fn(),
      chooseBackupDestination: vi.fn(),
      chooseRestoreSource: async () => inspection.path,
      writeUtf8Atomic: vi.fn(),
    },
    {
      create: vi.fn(),
      inspect: async () => inspection,
      stageRestore,
      getPendingRestore: vi.fn(),
      cancelPendingRestore: vi.fn(),
      compatibilityIssues: () => [],
    },
    { collect: vi.fn() },
  );
  async function inspect() {
    const candidate = await service.inspectRestoreCandidate();
    if (candidate.status !== 'READY') throw new Error('Expected a restore candidate');
    return candidate.candidateToken;
  }
  const first = await inspect();
  await expect(service.scheduleRestore(first)).rejects.toThrow('Disk full');
  await expect(service.scheduleRestore(first)).rejects.toThrow('inspect the backup again');
  expect(stageRestore).toHaveBeenCalledOnce();
  const second = await inspect();
  expect(second).not.toBe(first);
  await expect(service.scheduleRestore(second)).resolves.toEqual(pending);
  await expect(service.scheduleRestore(second)).rejects.toThrow('inspect the backup again');
  expect(stageRestore).toHaveBeenCalledTimes(2);
  expect(stageRestore).toHaveBeenLastCalledWith(inspection.path, inspection.sha256);
});
