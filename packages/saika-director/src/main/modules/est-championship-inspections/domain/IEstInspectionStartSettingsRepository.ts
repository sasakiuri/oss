import type { OperationalMode } from '@/shared/ipc/contracts/operationalSettings.schema';
export interface EstInspectionStartSettings {
  readonly competitionId: string;
  readonly championshipId: string | null;
  readonly mode: OperationalMode;
  readonly laneTargets: readonly { readonly laneId: string; readonly targetIdentifiers: readonly string[] }[];
}
export interface IEstInspectionStartSettingsRepository {
  find(competitionId: string): EstInspectionStartSettings | null;
  save(settings: EstInspectionStartSettings): void;
}
