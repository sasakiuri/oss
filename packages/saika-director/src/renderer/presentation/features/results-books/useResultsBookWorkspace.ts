import { useState } from 'react';

import { useEvent } from '@/renderer/presentation/hooks/useEvent';
import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { operatorAccessService, resultsBooksService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { ResultsBookExportAttempt, ResultsBookWorkspaceDto } from '@/shared/ipc/contracts';

import { downloadFile } from '../shared/common/downloadFile';

type Input<F extends (input: never) => unknown> = Omit<Parameters<F>[0], 'championshipId'>;

/** A record claim as the form holds it: `achievedAt` is a `datetime-local` value. */
export type RecordClaimInput = Omit<Input<typeof resultsBooksService.createRecordClaim>, 'achievedAt'> & {
  achievedAt: string;
};

/**
 * Results Book commands for one championship. Each resolves `true` when it succeeded; `onSaved` runs right after the
 * returned workspace is stored, while the command still counts as busy.
 */
export interface ResultsBookCommands {
  appointOfficial: (input: Input<typeof resultsBooksService.appointOfficial>, onSaved: () => void) => Promise<boolean>;
  revokeOfficial: (input: Input<typeof resultsBooksService.revokeOfficial>) => Promise<boolean>;
  createRecordClaim: (input: RecordClaimInput, onSaved: () => void) => Promise<boolean>;
  appendRecordClaimEntry: (input: Input<typeof resultsBooksService.appendRecordClaimEntry>) => Promise<boolean>;
  generateBook: (input: Input<typeof resultsBooksService.generateBook>) => Promise<boolean>;
  signBook: (input: Input<typeof resultsBooksService.signBook>) => Promise<boolean>;
  prepareBookPdf: (input: Input<typeof resultsBooksService.prepareBookPdf>) => Promise<boolean>;
  downloadStatus: (
    bookId: string,
    transfer?: {
      transferId: string;
      exportId: string;
      edition: number;
      fileFormat: ResultsBookExportAttempt['format'];
      documentSha256: string;
      recipientSystem: string;
    },
  ) => Promise<boolean>;
  recordAward: (input: Input<typeof resultsBooksService.recordAward>) => Promise<boolean>;
  recordTransferEvent: (input: Input<typeof resultsBooksService.recordTransferEvent>) => Promise<boolean>;
  recordCorrectionNotice: (input: Input<typeof resultsBooksService.recordCorrectionNotice>) => Promise<boolean>;
  withdrawBook: (input: Input<typeof resultsBooksService.withdrawBook>) => Promise<boolean>;
  finalizeBook: (input: Input<typeof resultsBooksService.finalizeBook>) => Promise<boolean>;
  exportBook: (bookId: string, format: 'JSON' | 'HTML' | 'PDF', archive?: boolean) => Promise<boolean>;
}

type WorkspaceResponse = Awaited<ReturnType<typeof resultsBooksService.appointOfficial>>;
type SigningAccount = { id: string; name: string };

/** One read of the workspace and the signing accounts: what each answered, and the failure to show. */
interface ResultsBookRead {
  readonly workspace: ResultsBookWorkspaceDto | null;
  readonly signingAccounts: SigningAccount[] | null;
  readonly failure: string | null;
}

/** Reads the workspace and the signing accounts together; a failed workspace read leaves no workspace. */
async function readResultsBook(championshipId: string): Promise<ResultsBookRead> {
  try {
    const [response, accounts] = await Promise.all([
      resultsBooksService.getWorkspace({ championshipId }),
      operatorAccessService.getSigningAccounts(),
    ]);
    return {
      workspace: response.success ? response.data : null,
      signingAccounts: accounts.success ? accounts.data : null,
      // When both fail, the signing accounts' failure is the one shown.
      failure: !accounts.success ? accounts.error.message : !response.success ? response.error.message : null,
    };
  } catch (caught) {
    return { workspace: null, signingAccounts: null, failure: errorMessage(caught) };
  }
}

/**
 * Owns the Results Book workspace of one championship, the signing accounts and every Results Book command. A read
 * clears the error when it starts; a failed read leaves no workspace and keeps the signing accounts read last.
 */
export function useResultsBookWorkspace(championshipId: string) {
  const [signingAccounts, setSigningAccounts] = useState<SigningAccount[]>([]);
  const { busy, error, setError, run } = useAsyncAction();
  const query = useScopedQuery(championshipId, {
    fetch: () => readResultsBook(championshipId),
    setError,
    onData: (read) => {
      if (read.signingAccounts) setSigningAccounts(read.signingAccounts);
      if (read.failure !== null) setError(read.failure);
    },
  });
  const workspace = query.data?.workspace ?? null;
  const load = query.reload;
  const setWorkspace = (saved: ResultsBookWorkspaceDto) =>
    query.setNewest({ workspace: saved, signingAccounts: null, failure: null });

  useEvent('resultsBookPublicationChanged', (event) => {
    if (event.championshipId === championshipId) void load();
  });

  const mutate = (request: () => Promise<WorkspaceResponse>, onSaved?: () => void) =>
    run(async () => {
      setWorkspace(unwrap(await request()));
      onSaved?.();
    });

  const commands: ResultsBookCommands = {
    appointOfficial: (input, onSaved) =>
      mutate(() => resultsBooksService.appointOfficial({ championshipId, ...input }), onSaved),
    revokeOfficial: (input) => mutate(() => resultsBooksService.revokeOfficial({ championshipId, ...input })),
    // The time is converted inside the command so that an invalid value is reported like a failed command.
    createRecordClaim: (input, onSaved) =>
      mutate(
        () =>
          resultsBooksService.createRecordClaim({
            championshipId,
            ...input,
            achievedAt: new Date(input.achievedAt).toISOString(),
          }),
        onSaved,
      ),
    appendRecordClaimEntry: (input) =>
      mutate(() => resultsBooksService.appendRecordClaimEntry({ championshipId, ...input })),
    generateBook: (input) => mutate(() => resultsBooksService.generateBook({ championshipId, ...input })),
    signBook: (input) => mutate(() => resultsBooksService.signBook({ championshipId, ...input })),
    prepareBookPdf: (input) =>
      run(async () => {
        try {
          setWorkspace(unwrap(await resultsBooksService.prepareBookPdf({ championshipId, ...input })));
        } catch (error) {
          await load();
          throw error;
        }
      }),
    downloadStatus: (bookId, transfer) =>
      run(async () => {
        const notice = unwrap(await resultsBooksService.getPublicationStatus({ bookId }));
        const contents = transfer
          ? { format: 'saika-results-book-transfer', formatVersion: 1, transfer, publication: notice }
          : notice;
        downloadFile(
          transfer
            ? `results-transfer-${transfer.transferId}-r${notice.statusRevision}.json`
            : `results-book-${notice.publicationId}-status-r${notice.statusRevision}.json`,
          new Blob([JSON.stringify(contents, null, 2) + '\n'], { type: 'application/json' }),
        );
      }),
    recordAward: (input) => mutate(() => resultsBooksService.recordAward({ championshipId, ...input })),
    recordTransferEvent: (input) => mutate(() => resultsBooksService.recordTransferEvent({ championshipId, ...input })),
    recordCorrectionNotice: (input) =>
      mutate(() => resultsBooksService.recordCorrectionNotice({ championshipId, ...input })),
    withdrawBook: (input) => mutate(() => resultsBooksService.withdrawBook({ championshipId, ...input })),
    finalizeBook: (input) => mutate(() => resultsBooksService.finalizeBook({ championshipId, ...input })),
    exportBook: (bookId, format, archive) =>
      run(async () => {
        try {
          const request = archive ? resultsBooksService.exportArchivedBook : resultsBooksService.exportBook;
          unwrap(await request({ bookId, format }));
        } finally {
          await load();
        }
      }),
  };

  return { workspace, signingAccounts, busy, error, load, commands };
}
