// SPDX-License-Identifier: MIT
import {
  command,
  defineContract,
  defineEvent,
  defineEventContract,
  query,
  type InferBridge,
} from '@sasakiuri/saika-ipc';
import { z } from 'zod';

import { AppStateSchema, AudienceStateSchema, CommandSchema, VistaNodeSchema } from './model';

/**
 * Requests of the operator and audience windows. Each channel carries the value itself, without a response
 * envelope: a failure rejects the request. The preload checks every response against its output schema.
 */
export const vistaContract = defineContract('vista', {
  getState: query(AppStateSchema, { channel: 'vista:state' }),
  command: command(CommandSchema, z.void(), { channel: 'vista:command' }),
  discover: query(z.array(VistaNodeSchema), { channel: 'vista:discover' }),
  getAudience: query(AudienceStateSchema, { channel: 'vista:audience' }),
  rendered: command(z.number().int().positive(), z.void(), { channel: 'vista:rendered' }),
});

/** Notifications from the main process to the windows. */
export const vistaEvents = defineEventContract('vista', {
  /** The state a window shows may have changed, so it reads it again. */
  changed: defineEvent(z.undefined(), { channel: 'vista:changed' }),
});

/** The operator and audience bridge, `window.vista`. */
export type VistaBridge = InferBridge<typeof vistaContract> & {
  /** Calls `callback` on every change notification until the returned function is called. */
  onChange(callback: () => void): () => void;
};

declare global {
  interface Window {
    vista: VistaBridge;
  }
}
