// SPDX-License-Identifier: Apache-2.0
import type { ShotTimingSettings } from '@sasakiuri/saika-protocol/ShotTimingSettings';
import { useState } from 'react';

import { useBusyAction } from '@/renderer/presentation/hooks/useBusyAction';
import { timedTargetService } from '@/renderer/services/timedTargetService';
import type {
  ApplyTimingProfile,
  RecordTimingInstallation,
  SaveTimingProfile,
  TimingProfileStatus,
} from '@/shared/ipc/contracts/timingProfiles.schema';

/**
 * The measured timing profiles: their status, the selected profile and the installation confirmation, and the
 * commands that load, apply, record and save. Each command clears the status message, runs with the shared busy
 * flag and error, and an applied profile or recorded installation passes its settings to `onApplied`.
 */
export function useTimingProfilesPanel(onApplied: (settings: ShotTimingSettings) => void) {
  const [status, setStatus] = useState<TimingProfileStatus | null>(null);
  const [selected, setSelected] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const { busy, error, run } = useBusyAction();
  const [message, setMessage] = useState<string | null>(null);
  const act = (work: () => Promise<void>) => {
    setMessage(null);
    return run(work);
  };

  const loadProfiles = () =>
    act(async () => {
      setStatus(await timedTargetService.getTimingProfiles());
      setConfirmed(false);
    });

  const applyProfile = (input: ApplyTimingProfile) =>
    act(async () => {
      const result = await timedTargetService.applyTimingProfile(input);
      setStatus(result);
      setConfirmed(false);
      onApplied(result.settings);
      setMessage('Measured timing profile applied.');
    });

  const recordInstallation = (input: RecordTimingInstallation) =>
    act(async () => {
      const result = await timedTargetService.recordTimingInstallation(input);
      setStatus(result);
      setConfirmed(false);
      onApplied(result.settings);
      setMessage('Installation recorded. Review timing measurements for this configuration.');
    });

  /** Assign identity and convert the local form times inside the command's error boundary. */
  const saveProfile = (draft: Omit<SaveTimingProfile, 'id'>) =>
    act(async () => {
      const input = {
        ...draft,
        id: crypto.randomUUID(),
        measuredAt: new Date(draft.measuredAt).toISOString(),
        ...(draft.validUntil ? { validUntil: new Date(draft.validUntil).toISOString() } : {}),
      };
      const result = await timedTargetService.saveTimingProfile(input);
      setStatus(result);
      setSelected(input.id);
      setConfirmed(false);
      setMessage('Measurement saved. Select Apply to change the active bounds.');
    });

  return {
    status,
    selected,
    setSelected,
    confirmed,
    setConfirmed,
    busy,
    error,
    message,
    loadProfiles,
    applyProfile,
    recordInstallation,
    saveProfile,
  };
}
