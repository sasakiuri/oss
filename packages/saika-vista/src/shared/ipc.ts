// SPDX-License-Identifier: Apache-2.0
import {
  command,
  defineContract,
  defineEvent,
  defineEventContract,
  query,
  type InferBridge,
} from '@sasakiuri/saika-ipc';
import { AppUpdateStateSchema } from '@sasakiuri/saika-updater';
import { createUpdaterContract } from '@sasakiuri/saika-updater/ipc';
import type { AppUpdateSource } from '@sasakiuri/saika-updater/renderer';
import { z } from 'zod';

import { AudienceUpdateSchema, AudienceVersionsSchema } from './audienceUpdates';
import { AppStateSchema, AudienceStateSchema, CommandSchema, VistaNodeSchema } from './model';

/** Main opts only the local operator window into the controls in the sandboxed preload. */
export const OPERATOR_ARGUMENT = '--saika-vista-operator';

/**
 * Requests of the operator and audience windows. Each channel carries the value itself, without a response
 * envelope: a failure rejects the request. The preload checks every response against its output schema.
 */
export const vistaContract = defineContract('vista', {
  getState: query(AppStateSchema, { channel: 'vista:state' }),
  command: command(CommandSchema, z.void(), { channel: 'vista:command' }),
  discover: query(z.array(VistaNodeSchema), { channel: 'vista:discover' }),
  getAudience: query(AudienceStateSchema, { channel: 'vista:audience' }),
  refreshAudience: query(AudienceVersionsSchema, AudienceUpdateSchema, { channel: 'vista:audience-refresh' }),
  rendered: command(z.number().int().positive(), z.void(), { channel: 'vista:rendered' }),
});

/** The operator window's update procedures, answered with response envelopes like Lane's and Director's. */
export const updaterContract = createUpdaterContract({
  getUpdateState: 'vista:updates-state',
  checkForUpdates: 'vista:updates-check',
  quitAndInstall: 'vista:updates-install',
});

/** Notifications from the main process to the windows. */
export const vistaEvents = defineEventContract('vista', {
  /** The state a window shows may have changed, so it reads it again. */
  changed: defineEvent(z.undefined(), { channel: 'vista:changed' }),
  /** The update state changed; sent to the operator window. */
  updateStateChanged: defineEvent(AppUpdateStateSchema, { channel: 'vista:updates-changed' }),
});

/** Procedures across both roles. The preload exposes only the current window's subset. */
export type VistaBridge = Omit<InferBridge<typeof vistaContract>, 'refreshAudience'> & {
  /** Calls `callback` on every change notification until the returned function is called. */
  onChange(callback: () => void): () => void;
};

declare global {
  interface Window {
    vista: VistaBridge;
    /** The operator window's update bridge; a failed request rejects with the main process's message. */
    vistaUpdates: AppUpdateSource;
  }
}
