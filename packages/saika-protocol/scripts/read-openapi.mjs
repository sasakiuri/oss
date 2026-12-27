// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs';

import yaml from 'js-yaml';

/** The generator and the contract tests read the same document. Each verifies the shapes it uses.
 * @type {unknown}
 */
export const openApi = yaml.load(readFileSync(new URL('../contracts/v3/openapi.yaml', import.meta.url), 'utf8'));
