import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { irregularShotCasesContract } from '@/shared/ipc/contracts';

import { IrregularShotCaseService } from './application/IrregularShotCaseService';

export const irregularShotCasesModule = defineModule({
  name: 'irregularShotCases',
  deps: [
    'championshipRecordReader',
    'ipcRouter',
    'irregularShotCaseRepository',
    'competitionShotJournal',
    'rangeIncidentReportRepository',
    'scoringDecisionRepository',
    'competitionTypeRegistry',
  ],
  register({
    championshipRecordReader,
    ipcRouter,
    irregularShotCaseRepository,
    competitionShotJournal,
    rangeIncidentReportRepository,
    scoringDecisionRepository,
    competitionTypeRegistry,
  }) {
    const service = new IrregularShotCaseService(
      championshipRecordReader,
      irregularShotCaseRepository,
      competitionShotJournal,
      rangeIncidentReportRepository,
      scoringDecisionRepository,
      competitionTypeRegistry,
    );
    ipcRouter.register(irregularShotCasesContract, {
      list: async (input) => service.list(input),
      create: async (input) => service.create(input),
      addEvidence: async (input) => service.addEvidence(input),
      appendEntry: async (input) => service.appendEntry(input),
    });
  },
});
