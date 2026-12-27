// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';

/** Hash the text the HTML parser exposes, including its newline normalization. */
export function scriptHashes(document: Document): string[] {
  return [...document.querySelectorAll('script:not([src])')].map(
    (script) =>
      `'sha256-${createHash('sha256')
        .update(script.textContent ?? '')
        .digest('base64')}'`,
  );
}
