import { MalfunctionScoreSheetService } from './application/MalfunctionScoreSheetService';
import { ElectronMalfunctionScoreSheetExporter } from './infra/ElectronMalfunctionScoreSheetExporter';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { qualificationMalfunctionsContract } from '@/shared/ipc/contracts';

import { DirectorQualificationMalfunctionSubjectResolver } from './application/DirectorQualificationMalfunctionSubjectResolver';
import { QualificationMalfunctionService } from './application/QualificationMalfunctionService';
import { RegistryQualificationMalfunctionPolicyResolver } from './application/RegistryQualificationMalfunctionPolicyResolver';
import { ObservedQualificationMalfunctionLaneSource } from './infra/ObservedQualificationMalfunctionLaneSource';
import { ObservedQualificationMalfunctionSignalSource } from './infra/ObservedQualificationMalfunctionSignalSource';

export const qualificationMalfunctionsModule = defineModule({
  name: 'qualificationMalfunctions',
  deps: [
    'eventBus',
    'ipcRouter',
    'competitionTypeRegistry',
    'eventRepository',
    'participantRepository',
    'qualificationMalfunctionRepository',
    'malfunctionScoreSheetRepository',
  ],
  register({
    eventBus,
    ipcRouter,
    competitionTypeRegistry,
    eventRepository,
    participantRepository,
    qualificationMalfunctionRepository: repository,
    malfunctionScoreSheetRepository,
  }) {
    const signals = new ObservedQualificationMalfunctionSignalSource();
    const lanes = new ObservedQualificationMalfunctionLaneSource();
    const scoreSheets = new MalfunctionScoreSheetService(
      repository,
      malfunctionScoreSheetRepository,
      new ElectronMalfunctionScoreSheetExporter(),
    );
    const service = new QualificationMalfunctionService(
      repository,
      new RegistryQualificationMalfunctionPolicyResolver(eventRepository, competitionTypeRegistry),
      new DirectorQualificationMalfunctionSubjectResolver(participantRepository, lanes),
      signals,
    );
    ipcRouter.register(qualificationMalfunctionsContract, {
      previewScoreSheet: async (input) => scoreSheets.preview(input),
      saveScoreSheet: async ({ input, id, expectedDigest }) => scoreSheets.save(input, id, expectedDigest),
      listScoreSheets: async ({ caseId }) => scoreSheets.list(caseId),
      exportScoreSheet: async ({ id }) => scoreSheets.export(id),
      listByCompetition: async ({ competitionId }) => service.listByCompetition(competitionId),
      getById: async ({ caseId }) => service.getById(caseId),
      create: async (input) => service.create(input),
      appendEntry: async (input) => service.appendEntry(input),
    });
    // Observing from registration on keeps the retained Lane states MQTT delivers when it starts.
    const unsubscribe = eventBus.on('MqttControlStateChanged', (event) => {
      lanes.observe(event.snapshot);
      signals.observe(event.snapshot);
    });
    return {
      lifecycle: [
        {
          name: 'QualificationMalfunctionSignalSource',
          start: () => Promise.resolve(),
          stop: () => {
            unsubscribe();
            return Promise.resolve();
          },
        },
      ],
    };
  },
});
