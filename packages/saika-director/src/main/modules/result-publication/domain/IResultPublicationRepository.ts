import type { ResultPublicationStatusDto, ResultScope } from '@/shared/ipc/contracts';
import type { PublicationRow } from '@/shared/ipc/contracts/resultPublication.contract';
import type { ResultPublicationEntry } from './ResultPublicationEntry';

export interface PublicationCommandResult {
  readonly key: string;
  readonly digest: string;
  readonly summary: Omit<ResultPublicationStatusDto, 'history' | 'currentRows' | 'publishedRows'>;
  // A preliminary entry already retains its complete list.
  readonly officialRows?: PublicationRow[];
}

export interface IResultPublicationRepository {
  append(entry: ResultPublicationEntry, expectedPublicationRevision: string, command?: PublicationCommandResult): void;
  findByEvent(eventId: string, resultScope: ResultScope): ResultPublicationEntry[];
  findCommand(
    key: string,
    digest: string,
  ): { command: PublicationCommandResult; history: ResultPublicationEntry[] } | null;
}
