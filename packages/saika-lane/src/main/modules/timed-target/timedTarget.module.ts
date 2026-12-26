// SPDX-License-Identifier: Apache-2.0
import type { LaneHandlers } from '@/main/shared-infra/ipc/IpcRouter';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { timedTargetContract } from '@/shared/ipc/contracts/timedTarget.contract';

import { timedTargetEventForwarding } from './application/timedTargetEventForwarding';
import { toTimedTargetStateDto } from './toTimedTargetStateDto';

export const timedTargetModule = defineModule({
  name: 'timed-target',
  deps: ['ipcRouter', 'timedTargetControl', 'timingProfileService'],
  register({ ipcRouter, timedTargetControl, timingProfileService }) {
    const handlers: LaneHandlers<typeof timedTargetContract> = {
      analyzeMeasurements: async (input) => timingProfileService.analyzeMeasurements(input),
      getTimingProfiles: async () => timingProfileService.status(),
      recordTimingInstallation: (input) => timingProfileService.recordInstallation(input),
      saveTimingProfile: (input) => timingProfileService.save(input),
      applyTimingProfile: (input) => timingProfileService.apply(input),
      getTimingSettings: async () => timingProfileService.effectiveSettings(),
      setTimingSettings: (input) => timingProfileService.setManualSettings(input),
      getState: async () => {
        const state = timedTargetControl.getState();
        return state ? toTimedTargetStateDto(state) : null;
      },
      cancel: async (input) =>
        toTimedTargetStateDto(
          timedTargetControl.cancel({ sequenceId: input.sequenceId, reason: `Lane operator: ${input.reason}` }),
        ),
    };
    ipcRouter.register(timedTargetContract, handlers);

    return { eventForwarding: timedTargetEventForwarding };
  },
});
