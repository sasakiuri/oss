// SPDX-License-Identifier: Apache-2.0
import { ipcInvokeEvent } from '@/main/shared-infra/ipc/IpcRouter';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import {
  eventsContract,
  operatorAccessContract,
  type IpcEvents,
  type OperatorAccessStatus,
} from '@/shared/ipc/contracts';

import { OperatorSessionNotifier } from './application/OperatorSessionNotifier';

export const operatorAccessModule = defineModule({
  name: 'operatorAccess',
  deps: ['ipcRouter', 'operatorAccessService', 'windowManager'],
  register({ ipcRouter, operatorAccessService: service, windowManager }) {
    // A window that read its status gets operatorSessionChanged whenever that status changes, also on expiry.
    const notifier = new OperatorSessionNotifier({
      status: (senderId) => service.status(senderId),
      send: (senderId, status: IpcEvents['operatorSessionChanged']) =>
        windowManager.sendTo(senderId, eventsContract.channels.operatorSessionChanged, status),
      schedule: (delayMs, callback) => {
        const timer = setTimeout(callback, delayMs);
        timer.unref();
        return () => clearTimeout(timer);
      },
      now: Date.now,
    });
    service.onChange(() => notifier.changed());
    const observed = new WeakSet<Electron.WebContents>();
    // Watch before starting asynchronous credential work, including the window's very first call.
    const sender = (event: unknown) => {
      const contents = ipcInvokeEvent(event).sender;
      if (contents.isDestroyed()) throw new Error('Operator window is closed');
      const id = contents.id;
      if (!observed.has(contents)) {
        observed.add(contents);
        contents.once('destroyed', () => {
          notifier.unfollow(id);
          service.endSession(id);
        });
      }
      return id;
    };
    const followed = (event: unknown, status: OperatorAccessStatus) => {
      const contents = ipcInvokeEvent(event).sender;
      if (!contents.isDestroyed()) notifier.follow(contents.id, status);
      return status;
    };
    ipcRouter.register(operatorAccessContract, {
      getSigningAccounts: async () => service.signingAccounts(),
      status: async (event) => followed(event, service.status(sender(event))),
      signIn: async (input, event) => followed(event, await service.signIn(sender(event), input.name, input.password)),
      signOut: async (event) => followed(event, service.signOut(sender(event))),
      setEnabled: async (input, event) => followed(event, service.setEnabled(sender(event), input.enabled)),
      saveAccount: async (input, event) => followed(event, await service.saveAccount(sender(event), input)),
      getAdministration: async (event) => service.administration(sender(event)),
    });
  },
});
