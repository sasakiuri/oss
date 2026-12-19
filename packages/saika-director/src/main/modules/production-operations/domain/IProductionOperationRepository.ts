import type { ProductionOperationEntryDto } from '@/shared/ipc/contracts/productionOperations.contract';
export type ProductionOperationAction = ProductionOperationEntryDto['action'];

export interface ProductionOperationEntry {
  id: string;
  competitionId: string;
  competitionTypeId: string;
  roundName: string;
  phase: string;
  action: ProductionOperationAction;
  statement: string;
  officialName: string;
  recordedAt: string;
}

export interface IProductionOperationRepository {
  append(entry: ProductionOperationEntry): void;
  findByCompetition(competitionId: string): ProductionOperationEntry[];
}
