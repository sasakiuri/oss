// SPDX-License-Identifier: MIT
import { EstBackupCaptureService, EstBackupParserReferences } from '@/main/modules/est-backup-capture';
import { ElectronEstBackupFeedSelector } from '@/main/modules/est-backup-capture/infra/ElectronEstBackupFeedSelector';
import { SqliteEstBackupCapturePlanRepository } from '@/main/modules/est-backup-capture/infra/SqliteEstBackupCapturePlanRepository';
import { EstBackupSourceService } from '@/main/modules/est-backup-sources';
import { SqliteEstBackupSourceRepository } from '@/main/modules/est-backup-sources/infra/SqliteEstBackupSourceRepository';
import {
  CanonicalCsvEstBackupRecordParser,
  CanonicalJsonEstBackupRecordParser,
  EstBackupRecordImportService,
  EstBackupRecordParserRegistry,
  EstBackupVerificationService,
} from '@/main/modules/est-backup-verification';
import {
  chooseEstBackupSourcePath,
  ElectronEstBackupRecordFileGateway,
} from '@/main/modules/est-backup-verification/infra/ElectronEstBackupRecordFileGateway';
import { readEstBackupRecordFile } from '@/main/modules/est-backup-verification/infra/readEstBackupRecordFile';
import { FinalEstBackupSubjectSource } from '@/main/modules/est-backup-verification/infra/FinalEstBackupSubjectSource';
import { SqliteEstBackupVerificationRepository } from '@/main/modules/est-backup-verification/infra/SqliteEstBackupVerificationRepository';
import { FinalResultVerificationSource } from '@/main/modules/result-verification/infra/FinalResultVerificationSource';
import type { ServiceRegistry } from '@/main/shared-infra/module/ModuleDefinition';

import type { CompetitionServices } from './createCompetitionServices';
import type { OperatorServices } from './createOperatorServices';

type BackupServicesDependencies = Pick<
  ServiceRegistry,
  | 'database'
  | 'queryBus'
  | 'finalResultsReader'
  | 'mixedTeamFinalResultRepository'
  | 'competitionTypeRegistry'
  | 'qualificationResultsReader'
  | 'teamResultsService'
> &
  Pick<OperatorServices, 'policyEvents'> &
  Pick<CompetitionServices, 'participantRepository'>;

/** Composes backup services from explicit dependencies. */
export function createBackupServices({
  database,
  policyEvents,
  queryBus,
  finalResultsReader,
  mixedTeamFinalResultRepository,
  competitionTypeRegistry,
  participantRepository,
  qualificationResultsReader,
  teamResultsService,
}: BackupServicesDependencies) {
  const estBackupRecordParsers = new EstBackupRecordParserRegistry([
    new CanonicalJsonEstBackupRecordParser(),
    new CanonicalCsvEstBackupRecordParser(),
  ]);
  const estBackupSourceService = new EstBackupSourceService(
    new SqliteEstBackupSourceRepository(database),
    (id) => policyEvents.findById(id) !== null,
  );
  const estBackupRecordImportService = new EstBackupRecordImportService(
    new ElectronEstBackupRecordFileGateway(estBackupRecordParsers.supportedExtensions),
    estBackupRecordParsers,
    estBackupSourceService,
  );
  const estBackupFeedSelector = new ElectronEstBackupFeedSelector({
    choosePath: chooseEstBackupSourcePath,
    read: readEstBackupRecordFile,
  });
  const estBackupParserReferences = new EstBackupParserReferences();
  const estBackupCapturePlans = new SqliteEstBackupCapturePlanRepository(database);
  const estBackupCaptureService = new EstBackupCaptureService(
    estBackupFeedSelector,
    estBackupRecordImportService,
    (id) => policyEvents.findById(id) !== null,
    estBackupRecordImportService.supportedExtensions,
    {
      plans: estBackupCapturePlans,
      restoreFeed: (reference) => estBackupFeedSelector.restore(reference),
      describeParser: (parser) => estBackupParserReferences.describe(parser),
      restoreParser: (reference) => estBackupParserReferences.restore(reference),
    },
  );
  const finalVerificationSource = new FinalResultVerificationSource(
    queryBus,
    finalResultsReader,
    mixedTeamFinalResultRepository,
    competitionTypeRegistry,
  );
  const estBackupVerificationService = new EstBackupVerificationService(
    new SqliteEstBackupVerificationRepository(database),
    participantRepository,
    qualificationResultsReader,
    teamResultsService,
    new FinalEstBackupSubjectSource(finalVerificationSource, participantRepository),
    estBackupSourceService,
  );

  return {
    estBackupSourceService,
    estBackupRecordImportService,
    estBackupCapturePlans,
    estBackupCaptureService,
    finalVerificationSource,
    estBackupVerificationService,
  };
}

export type BackupServices = ReturnType<typeof createBackupServices>;
