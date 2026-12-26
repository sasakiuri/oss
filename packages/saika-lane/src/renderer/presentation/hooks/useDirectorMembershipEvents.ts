// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { logRendererError } from '@/renderer/presentation/stores/logStore';
import { subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';
import { mqttService } from '@/renderer/services/mqttService';
import { errorMessage } from '@/shared/errors/errorMessage';

/** Subscribe before querying so a delayed snapshot cannot overwrite a newer membership. */
export function useDirectorMembershipEvents(): void {
  useEffect(() => {
    const store = useDirectorMembershipStore.getState();
    store.beginHydration();
    // The store keeps the newer revision, so a reply older than an event cannot replace it.
    return subscribeThenQuery(window.electronAPI.on.directorMembershipChanged, mqttService.getDirectorMembership, {
      onEvent: store.applyChange,
      onReply: (membership) => store.completeHydration(membership),
      onError: (error) => {
        store.failHydration();
        logRendererError('director-membership-error', `Failed to load Director membership: ${errorMessage(error)}`);
      },
    });
  }, []);
}
