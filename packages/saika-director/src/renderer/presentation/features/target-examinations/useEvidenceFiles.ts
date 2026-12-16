import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { evidenceFilesService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { EvidenceFileDto } from '@/shared/ipc/contracts';

const noFiles: readonly EvidenceFileDto[] = [];

/**
 * Owns the stored files of one evidence item and the file commands. The files are read each time the list is
 * expanded and after an import. One busy flag and one error cover the reads and the commands; a read or a command
 * clears the error when it starts.
 */
export function useEvidenceFiles({
  caseId,
  evidenceId,
  expanded,
}: {
  caseId: string;
  evidenceId: string;
  expanded: boolean;
}) {
  const { busy, error, setError, run } = useAsyncAction();
  const files = useScopedQuery(`${evidenceId}:${expanded ? 'expanded' : 'collapsed'}`, {
    fetch: async () => (expanded ? unwrap(await evidenceFilesService.list({ evidenceId })) : noFiles),
    setError,
  });

  return {
    files: files.data ?? noFiles,
    busy: busy || (expanded && files.loading),
    error,
    exportFile: (id: string) =>
      run(async () => {
        unwrap(await evidenceFilesService.exportFile({ id }));
      }),
    importFile: (importedBy: string, statement: string) =>
      run(async () => {
        unwrap(
          await evidenceFilesService.importFile({
            id: crypto.randomUUID(),
            caseId,
            evidenceId,
            importedBy,
            statement,
          }),
        );
        await files.reload();
      }),
  };
}
