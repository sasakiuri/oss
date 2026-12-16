import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { publicationReviewPolicyService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type {
  PublicationReviewPolicyStatus,
  ResultPublicationReviewSettingsDto,
  ResultScope,
} from '@/shared/ipc/contracts';

/**
 * Owns the publication review settings of one event and result scope: the policy, read when the scope changes and on
 * `reload`, the settings draft that a read or a save replaces, and the save command, which clears the reason and then
 * calls `onChanged`. A response for a replaced read changes nothing.
 */
export function usePublicationReviewPolicy(eventId: string, resultScope: ResultScope, onChanged: () => Promise<void>) {
  const [mode, setMode] = useState<'INHERIT' | 'PINNED'>('INHERIT');
  const [settings, setSettings] = useState<ResultPublicationReviewSettingsDto | null>(null);
  const [profileFile, setProfileFile] = useState('');
  const [reason, setReason] = useState('');
  const { busy: saving, error, setError, run } = useAsyncAction();
  const [reloadCount, setReloadCount] = useState(0);
  /** Replaces the draft with the stored policy's. */
  const takeDraft = (policy: PublicationReviewPolicyStatus) => {
    setMode(policy.mode);
    setProfileFile(policy.history.at(-1)?.profileReview?.fileId ?? '');
    setSettings(policy.effectiveSettings);
  };
  // Each reload is a new visit: the policy is cleared until it is read again.
  const query = useScopedQuery<PublicationReviewPolicyStatus>(`${eventId}:${resultScope}:${reloadCount}`, {
    fetch: async () => unwrap(await publicationReviewPolicyService.get({ eventId, resultScope })),
    setError,
    failure: 'Failed to load event review settings',
    onData: takeDraft,
  });
  const status = query.data;

  /** Saves the draft with the responsible `officialName`. */
  async function save(officialName: string) {
    if (!status || !settings) return;
    await run(async () => {
      const response = await publicationReviewPolicyService.save({
        eventId,
        resultScope,
        mode,
        settings,
        expectedRevision: status.revision,
        ...(status.requiresProfileReview && { profileReviewFileId: profileFile.trim() || null }),
        officialName,
        reason,
      });
      const saved = unwrap(response);
      query.setNewest(saved);
      takeDraft(saved);
      setReason('');
      await onChanged();
    }, 'Failed to save event review settings');
  }

  return {
    status,
    mode,
    setMode,
    settings,
    setSettings,
    profileFile,
    setProfileFile,
    reason,
    setReason,
    error,
    saving,
    reload: () => setReloadCount((value) => value + 1),
    save,
  };
}
