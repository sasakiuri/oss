// SPDX-License-Identifier: Apache-2.0
import { allMigrations } from '@/main/infrastructure/database/migrations';
import { EvidenceFileService } from '@/main/modules/evidence-files';
import { ElectronEvidenceFileTransfer } from '@/main/modules/evidence-files/infra/ElectronEvidenceFileTransfer';
import { EvidenceFileArchiveSource } from '@/main/modules/evidence-files/infra/EvidenceFileArchiveSource';
import { SqliteEvidenceFileStore } from '@/main/modules/evidence-files/infra/SqliteEvidenceFileStore';
import { SqliteEvidenceFileRepository } from '@/main/modules/evidence-files/infra/SqliteEvidenceFileRepository';
import { TargetEvidenceFileSubjectSource } from '@/main/modules/evidence-files/infra/TargetEvidenceFileSubjectSource';
import { CompetitionEvidenceBundleBuilder, OperationalArchiveService } from '@/main/modules/operational-archives';
import { ElectronArchiveFileGateway } from '@/main/modules/operational-archives/infra/ElectronArchiveFileGateway';
import { SqliteCompetitionEvidenceSource } from '@/main/modules/operational-archives/infra/SqliteCompetitionEvidenceSource';
import { SqliteDatabaseBackupGateway } from '@/main/modules/operational-archives/infra/SqliteDatabaseBackupGateway';
import type { ServiceRegistry } from '@/main/composition/ServiceRegistry';

import type { CompetitionServices } from './createCompetitionServices';

type EvidenceServicesDependencies = { userDataPath: string; appVersion: string; dbPath: string } & Pick<
  ServiceRegistry,
  'database'
> &
  Pick<CompetitionServices, 'championshipRecordReader' | 'targetExaminationRepository'>;

/** Composes evidence services from explicit dependencies. */
export function createEvidenceServices({
  userDataPath,
  database,
  championshipRecordReader,
  targetExaminationRepository,
  appVersion,
  dbPath,
}: EvidenceServicesDependencies) {
  const evidenceFileStore = new SqliteEvidenceFileStore(database);
  const evidenceFileRepository = new SqliteEvidenceFileRepository(database);
  const evidenceFileService = new EvidenceFileService(
    evidenceFileRepository,
    evidenceFileStore,
    new ElectronEvidenceFileTransfer(),
    new TargetEvidenceFileSubjectSource(targetExaminationRepository),
  );
  const archiveFileGateway = new ElectronArchiveFileGateway();
  const operationalArchiveService = new OperationalArchiveService(
    championshipRecordReader,
    new SqliteCompetitionEvidenceSource(database),
    new CompetitionEvidenceBundleBuilder(appVersion),
    archiveFileGateway,
    new SqliteDatabaseBackupGateway(database, dbPath, userDataPath, allMigrations.at(-1)?.version ?? 0),
    new EvidenceFileArchiveSource(evidenceFileRepository, evidenceFileStore),
  );

  return { evidenceFileService, archiveFileGateway, operationalArchiveService };
}

export type EvidenceServices = ReturnType<typeof createEvidenceServices>;
