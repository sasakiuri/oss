// SPDX-License-Identifier: Apache-2.0
import { VISTA_API_BASE_PATH } from '@sasakiuri/saika-protocol/Vista';
import { z } from 'zod';

import { ScreenConfigSchema } from '../shared/model';

const DISPLAY_PATH = `${VISTA_API_BASE_PATH}/display`;

/** Paths that a Vista display PC serves to its controlling Vista. Lane and Director do not use them. */
export const VISTA_DISPLAY_PATH = {
  state: `${DISPLAY_PATH}/state`,
  register: `${DISPLAY_PATH}/register`,
  apply: `${DISPLAY_PATH}/apply`,
  frame: `${DISPLAY_PATH}/frame`,
  identify: `${DISPLAY_PATH}/identify`,
  remove: `${DISPLAY_PATH}/remove`,
  release: `${DISPLAY_PATH}/release`,
} as const;

/** The controller session a request comes from; every POST body carries it. */
export const OwnerSchema = z.object({
  controllerId: z.string().min(1),
  controllerGeneration: z.number().int().nonnegative().safe(),
});
export type DisplayOwner = z.infer<typeof OwnerSchema>;

const ScreenRequestSchema = OwnerSchema.extend({ screenId: z.string().min(1) });

/** The body of each POST request, by path. The controller builds and the display PC parses them with these. */
export const DISPLAY_REQUEST = {
  [VISTA_DISPLAY_PATH.register]: OwnerSchema,
  [VISTA_DISPLAY_PATH.apply]: OwnerSchema.extend({ config: ScreenConfigSchema }),
  [VISTA_DISPLAY_PATH.frame]: OwnerSchema.extend({
    sequence: z.number().int().nonnegative().safe(),
    configs: z.array(z.object({ id: z.string(), revision: z.number().int().positive() })),
    entries: z.array(z.unknown()),
  }),
  [VISTA_DISPLAY_PATH.identify]: ScreenRequestSchema,
  [VISTA_DISPLAY_PATH.remove]: ScreenRequestSchema,
  [VISTA_DISPLAY_PATH.release]: OwnerSchema,
};
export type DisplayPostPath = keyof typeof DISPLAY_REQUEST;
export type DisplayRequest<P extends DisplayPostPath> = z.infer<(typeof DISPLAY_REQUEST)[P]>;
