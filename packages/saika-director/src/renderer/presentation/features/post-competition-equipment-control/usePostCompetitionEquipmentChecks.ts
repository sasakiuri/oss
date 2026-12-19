import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { postCompetitionEquipmentControlService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  ConfirmEquipmentControlFailurePayload,
  IssueEquipmentControlNoticePayload,
  PostCompetitionEquipmentCheckDto,
  RecordEquipmentControlTestPayload,
  SelectEquipmentControlAthletesPayload,
  VoidEquipmentControlCheckPayload,
} from '@/shared/ipc/contracts';

import { mergeChecks } from './equipmentControlRules';

/**
 * Commands of the equipment-control workspace. Each merges the checks it returns and reports how many records it
 * updated. `onSaved` runs once the command succeeded, before the list changes. Each resolves `true` on success.
 */
export interface EquipmentControlCommands {
  select: (input: SelectEquipmentControlAthletesPayload, onSaved: () => void) => Promise<boolean>;
  issueNotice: (input: IssueEquipmentControlNoticePayload) => Promise<boolean>;
  recordTest: (input: RecordEquipmentControlTestPayload) => Promise<boolean>;
  confirmFailure: (input: ConfirmEquipmentControlFailurePayload) => Promise<boolean>;
  voidCheck: (input: VoidEquipmentControlCheckPayload) => Promise<boolean>;
}

const noChecks: readonly PostCompetitionEquipmentCheckDto[] = [];

/**
 * Owns the post-competition equipment checks of one event: the query, the commands, and their busy state, error and
 * notice. Only the newest query updates the list. The query and the commands report in one error; a query clears it
 * when it starts.
 */
export function usePostCompetitionEquipmentChecks(championshipId: string, eventId: string) {
  const { busy, error, setError, run } = useAsyncAction();
  const [notice, setNotice] = useState<string | null>(null);
  const checks = useScopedQuery(`${championshipId}:${eventId}`, {
    fetch: async () =>
      unwrap(await postCompetitionEquipmentControlService.list({ championshipId })).filter(
        (check) => check.eventId === eventId,
      ),
    setError,
  });

  const apply = (operation: () => Promise<PostCompetitionEquipmentCheckDto | PostCompetitionEquipmentCheckDto[]>) =>
    run(async () => {
      setNotice(null);
      const changed = await operation();
      const changedChecks = Array.isArray(changed) ? changed : [changed];
      checks.setNewest((current) =>
        mergeChecks(current ?? noChecks, changedChecks).filter((check) => check.eventId === eventId),
      );
      // A selection made during the first load returns only its own checks.
      if (checks.loading && checks.data === null) void checks.reloadInBackground();
      setNotice(`${changedChecks.length} equipment-control record(s) updated.`);
    });

  const commands: EquipmentControlCommands = {
    select: (input, onSaved) =>
      apply(async () => {
        const selected = unwrap(await postCompetitionEquipmentControlService.select(input));
        onSaved();
        return selected;
      }),
    issueNotice: (input) => apply(async () => unwrap(await postCompetitionEquipmentControlService.issueNotice(input))),
    recordTest: (input) => apply(async () => unwrap(await postCompetitionEquipmentControlService.recordTest(input))),
    confirmFailure: (input) =>
      apply(async () => unwrap(await postCompetitionEquipmentControlService.confirmFailure(input))),
    voidCheck: (input) => apply(async () => unwrap(await postCompetitionEquipmentControlService.voidCheck(input))),
  };

  return { checks: checks.data ?? noChecks, busy, error, notice, load: checks.reload, commands };
}
