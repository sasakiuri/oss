import { useState } from 'react';

import { athleteSanctionsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';

import type { AthleteSanctionCommands } from './athleteSanctionTypes';

/**
 * Owns a championship's identity and sanction workspace: the query, the commands, and their busy state, error and
 * notice. Each command replaces the workspace with the one it returns. The query and the commands report in one
 * error; a query clears it when it starts.
 */
export function useAthleteSanctionsWorkspace(championshipId: string) {
  const [notice, setNotice] = useState<string | null>(null);
  const { busy, error, setError, run } = useAsyncAction();
  const workspace = useScopedQuery(championshipId, {
    fetch: async () => unwrap(await athleteSanctionsService.getWorkspace({ championshipId })),
    setError,
  });

  /** Runs a command that returns its notice. The previous notice is cleared when the command starts. */
  const perform = (operation: () => Promise<string>) =>
    run(async () => {
      setNotice(null);
      setNotice(await operation());
    });

  const commands: AthleteSanctionCommands = {
    synchronize: (input) =>
      perform(async () => {
        const result = unwrap(await athleteSanctionsService.synchronizeIssfIdentities(input));
        workspace.setNewest(result.workspace);
        return `${result.identitiesCreated} identity record(s) created; ${result.participantsLinked} event entry link(s) added.`;
      }),
    createIdentity: (input) =>
      perform(async () => {
        workspace.setNewest(unwrap(await athleteSanctionsService.createIdentity(input)));
        return 'Manual championship identity created.';
      }),
    linkParticipant: (input) =>
      perform(async () => {
        workspace.setNewest(unwrap(await athleteSanctionsService.linkParticipant(input)));
        return input.correctsLinkId
          ? 'Identity link correction recorded.'
          : 'Event entry linked to the championship identity.';
      }),
    unlinkParticipant: (input) =>
      perform(async () => {
        workspace.setNewest(unwrap(await athleteSanctionsService.unlinkParticipant(input)));
        return 'Event entry link reversed. The audit history was retained.';
      }),
    imposeSanction: (input) =>
      perform(async () => {
        workspace.setNewest(unwrap(await athleteSanctionsService.imposeSanction(input)));
        return `${input.classificationCode} recorded. Review the affected results again.`;
      }),
    revokeSanction: (input) =>
      perform(async () => {
        workspace.setNewest(unwrap(await athleteSanctionsService.revokeSanction(input)));
        return 'Sanction revoked. The revocation and original decision remain in the audit history.';
      }),
  };

  return { workspace: workspace.data, busy, error, notice, load: workspace.reload, commands };
}
