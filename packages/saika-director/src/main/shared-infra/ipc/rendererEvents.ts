import { eventsContract } from '@/shared/ipc/contracts';

import type { SendRendererEvent } from './EventForwardingRule';

/** Sends typed renderer events through a window broadcaster, each on its `eventsContract` channel. */
export function rendererEventSender(windows: { broadcast(channel: string, data: unknown): void }): SendRendererEvent {
  return (event, payload) => windows.broadcast(eventsContract.channels[event], payload);
}
