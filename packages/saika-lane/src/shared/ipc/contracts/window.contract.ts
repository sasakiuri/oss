// SPDX-License-Identifier: Apache-2.0
import {
  CommandResponseSchema,
  command,
  commandDataResponseSchema,
  defineContract,
  query,
  queryResponseSchema,
} from '@sasakiuri/saika-ipc';
import { z } from 'zod';

export const OPERATOR_ARGUMENT = '--saika-lane-operator';

// ============================================================
// DTO schemas
// ============================================================

export const FullscreenStateDtoSchema = z.object({
  isFullscreen: z.boolean(),
});

const WindowStateDtoSchema = z.object({
  isMaximized: z.boolean(),
  isFullscreen: z.boolean(),
});

// ============================================================
// Custom response schemas
// ============================================================

const ToggleFullscreenResponseSchema = commandDataResponseSchema(FullscreenStateDtoSchema);
const MaximizeResponseSchema = commandDataResponseSchema(WindowStateDtoSchema);
const GetWindowStateResponseSchema = queryResponseSchema(WindowStateDtoSchema);

// ============================================================
// Contract definition
// ============================================================

export const windowContract = defineContract('window', {
  toggleFullscreen: command(ToggleFullscreenResponseSchema),
  minimize: command(CommandResponseSchema),
  /** Maximize or restore the window; answers with the new window state. */
  maximize: command(MaximizeResponseSchema),
  close: command(CommandResponseSchema),
  getWindowState: query(GetWindowStateResponseSchema),
});

// ============================================================
// Exported inferred types
// ============================================================

export type FullscreenStateDto = z.infer<typeof FullscreenStateDtoSchema>;
export type WindowStateDto = z.infer<typeof WindowStateDtoSchema>;
export type ToggleFullscreenResponse = z.infer<typeof ToggleFullscreenResponseSchema>;
