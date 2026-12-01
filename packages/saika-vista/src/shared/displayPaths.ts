// SPDX-License-Identifier: MIT
import { VISTA_API_BASE_PATH } from '@sasakiuri/saika-protocol/Vista';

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
