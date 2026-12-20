import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { incidentReportsContract } from '@/shared/ipc/contracts';

import { IncidentReportService } from './application/IncidentReportService';

export const incidentReportsModule = defineModule({
  name: 'incidentReports',
  deps: ['championshipRecordReader', 'ipcRouter', 'rangeIncidentReportRepository', 'scoringDecisionRepository'],
  register({ championshipRecordReader, ipcRouter, rangeIncidentReportRepository, scoringDecisionRepository }) {
    const service = new IncidentReportService(
      championshipRecordReader,
      rangeIncidentReportRepository,
      scoringDecisionRepository,
    );
    ipcRouter.register(incidentReportsContract, {
      listByEvent: async ({ eventId }) => service.listByEvent(eventId),
      getById: async ({ reportId }) => service.getById(reportId),
      create: async (input) => service.create(input),
      appendEntry: async (input) => service.appendEntry(input),
    });
  },
});
