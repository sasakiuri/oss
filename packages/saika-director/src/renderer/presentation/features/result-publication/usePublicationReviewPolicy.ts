import { useEffect, useState } from 'react';

import { publicationReviewPolicyService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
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
  const [status, setStatus] = useState<PublicationReviewPolicyStatus | null>(null);
  const [mode, setMode] = useState<'INHERIT' | 'PINNED'>('INHERIT');
  const [settings, setSettings] = useState<ResultPublicationReviewSettingsDto | null>(null);
  const [profileFile, setProfileFile] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    let active = true;
    setStatus(null);
    setError(null);
    void publicationReviewPolicyService
      .get({ eventId, resultScope })
      .then((response) => {
        if (!active) return;
        const policy = unwrap(response);
        setStatus(policy);
        setMode(policy.mode);
        setProfileFile(policy.history.at(-1)?.profileReview?.fileId ?? '');
        setSettings(policy.effectiveSettings);
      })
      .catch((caught: unknown) => {
        if (active) setError(errorMessage(caught, 'Failed to load event review settings'));
      });
    return () => {
      active = false;
    };
  }, [eventId, resultScope, reloadCount]);

  /** Saves the draft with the responsible `officialName`. */
  async function save(officialName: string) {
    if (!status || !settings) return;
    setSaving(true);
    setError(null);
    try {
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
      setStatus(saved);
      setMode(saved.mode);
      setProfileFile(saved.history.at(-1)?.profileReview?.fileId ?? '');
      setSettings(saved.effectiveSettings);
      setReason('');
      await onChanged();
    } catch (caught) {
      setError(errorMessage(caught, 'Failed to save event review settings'));
    } finally {
      setSaving(false);
    }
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
