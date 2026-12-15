import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { rangeInterruptionsContract } from '@/shared/ipc/contracts';

import { RangeInterruptionCommandService } from './application/RangeInterruptionCommandService';
import { RangeInterruptionService } from './application/RangeInterruptionService';
import { QualificationRecoveryExecutionService } from './application/QualificationRecoveryExecutionService';
import { QualificationRecoverySettlementService } from './application/QualificationRecoverySettlementService';
import {
  ApplyQualificationRecoveryTransportToken,
  CancelQualificationRecoveryTransportToken,
  StartQualificationRecoveryTransportToken,
} from './domain/IQualificationRecoveryExecutionTransport';
import { ApplyQualificationRecoverySettlementTransportToken } from './domain/IQualificationRecoverySettlementTransport';
import {
  LaneInterruptionCommandToken,
  RangeInterruptionCommandToken,
} from './domain/IRangeInterruptionCommandTransport';
import { SqliteQualificationRecoveryExecutionRepository } from './infra/SqliteQualificationRecoveryExecutionRepository';
import { SqliteQualificationRecoverySettlementRepository } from './infra/SqliteQualificationRecoverySettlementRepository';

export const rangeInterruptionsModule = defineModule({
  name: 'rangeInterruptions',
  deps: ['database', 'eventBus', 'commandBus', 'ipcRouter', 'rangeInterruptionRepository', 'competitionTypeRegistry'],
  register({ database, eventBus, commandBus, ipcRouter, rangeInterruptionRepository, competitionTypeRegistry }) {
    const executionRepository = new SqliteQualificationRecoveryExecutionRepository(database);
    const executionService = new QualificationRecoveryExecutionService(
      rangeInterruptionRepository,
      executionRepository,
      {
        start: (input) => commandBus.execute(StartQualificationRecoveryTransportToken, input),
        cancel: (input) => commandBus.execute(CancelQualificationRecoveryTransportToken, input),
        apply: (input) => commandBus.execute(ApplyQualificationRecoveryTransportToken, input),
      },
    );
    const settlementRepository = new SqliteQualificationRecoverySettlementRepository(database);
    const settlementService = new QualificationRecoverySettlementService(
      rangeInterruptionRepository,
      settlementRepository,
      executionRepository,
      {
        apply: (input) => commandBus.execute(ApplyQualificationRecoverySettlementTransportToken, input),
      },
    );
    const service = new RangeInterruptionService(
      rangeInterruptionRepository,
      competitionTypeRegistry,
      executionRepository,
      settlementRepository,
    );
    const commandService = new RangeInterruptionCommandService(rangeInterruptionRepository, service, {
      lane: (input) => commandBus.execute(LaneInterruptionCommandToken, input),
      range: (input) => commandBus.execute(RangeInterruptionCommandToken, input),
    });
    // Observing from registration on keeps the recovery states and shots MQTT delivers when it starts.
    const unsubscribe = [
      eventBus.on('QualificationRecoveryStateObserved', (event) => executionService.observeState(event.state)),
      eventBus.on('QualificationRecoveryShotObserved', (event) => executionService.observeShot(event.shot)),
    ];
    ipcRouter.register(rangeInterruptionsContract, {
      listAll: () => service.listAll(),
      listByScope: (scope) => service.listByScope(scope),
      create: (input) => service.create(input),
      linkScope: (input) => service.linkScope(input),
      appendEntry: (input) => service.appendEntry(input),
      recordTargetRecovery: (input) => service.recordTargetRecovery(input),
      applyLaneCommand: (input) => commandService.applyLaneCommand(input),
      applyRangeCommand: (input) => commandService.applyRangeCommand(input),
      recordQualificationTimedTargetRecoveryDecision: (input) =>
        service.recordQualificationTimedTargetRecoveryDecision(input),
      startQualificationRecoveryExecution: async (input) => {
        await executionService.start(input);
        return service.getById(input.caseId);
      },
      cancelQualificationRecoveryExecution: async (input) => {
        await executionService.cancel(input);
        return service.getById(input.caseId);
      },
      adjudicateQualificationRecoveryExecution: async (input) => {
        await executionService.adjudicate(input);
        return service.getById(input.caseId);
      },
      applyQualificationRecoverySettlement: async (input) => {
        await settlementService.apply(input);
        return service.getById(input.caseId);
      },
    });
    return {
      lifecycle: [
        {
          name: 'QualificationRecoveryObservations',
          start: () => Promise.resolve(),
          stop: () => {
            for (const stop of unsubscribe) stop();
            return Promise.resolve();
          },
        },
      ],
    };
  },
});
