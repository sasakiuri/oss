import type { EstBackupRecordParser, SelectedEstBackupRecordFile } from '@/main/modules/est-backup-verification';

import type { EstBackupSnapshotMode } from '../domain/EstBackupSnapshotPolicy';

/** Only the adapter interprets its versioned reference; the runner stores it opaquely. */
export interface EstBackupAdapterReference {
  readonly adapter: string;
  readonly options: Record<string, unknown>;
}
export interface IEstBackupFeed {
  readonly label: string;
  readonly reference?: EstBackupAdapterReference;
  read(): Promise<SelectedEstBackupRecordFile>;
}
export interface EstBackupCapturePlan {
  readonly journalReferenceId?: string;
  readonly eventId: string;
  readonly sourceLabel: string;
  readonly feed: EstBackupAdapterReference;
  readonly parser: EstBackupAdapterReference | null;
  readonly intervalMilliseconds: number;
  readonly snapshotMode: EstBackupSnapshotMode;
  readonly resumeOnStartup: boolean;
  readonly enabled: boolean;
}
export interface IEstBackupCapturePlanRepository {
  find(eventId: string): EstBackupCapturePlan | null;
  list(): readonly EstBackupCapturePlan[];
  save(plan: EstBackupCapturePlan): void;
  remove(eventId: string): void;
}
export interface IEstBackupCapturePersistence {
  readonly plans: IEstBackupCapturePlanRepository;
  restoreFeed(reference: EstBackupAdapterReference): Promise<IEstBackupFeed>;
  describeParser(parser: EstBackupRecordParser): EstBackupAdapterReference;
  restoreParser(reference: EstBackupAdapterReference): EstBackupRecordParser;
}
