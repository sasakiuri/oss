// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readFileSync } from 'node:fs';

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const invalid = () => new SyntaxError('Access files require valid UTF-8 JSON with unique property names.');

/** In valid JSON each colon outside a string introduces exactly one object member. */
function memberCount(source) {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    if (quoted && source[i] === '\\') i++;
    else if (source[i] === '"') quoted = !quoted;
    else if (!quoted && source[i] === ':') count++;
  }
  return count;
}

/**
 * Enrollment and the service must interpret the same fields. A local registry can be larger than a wire
 * command. Keep the native JSON grammar and check that parsing discarded no member, including escaped keys.
 * Leave filesystem errors intact, but keep JSON excerpts out of diagnostics.
 * @param {string} path
 */
export function readAccessJson(path) {
  const bytes = readFileSync(path);
  try {
    const source = utf8.decode(bytes);
    let members = 0;
    const result = JSON.parse(source, (key, value) => {
      if (!key.isWellFormed() || (typeof value === 'string' && !value.isWellFormed())) throw invalid();
      if (value && typeof value === 'object' && !Array.isArray(value)) members += Object.keys(value).length;
      return value;
    });
    if (members !== memberCount(source)) throw invalid();
    return result;
  } catch {
    throw invalid();
  }
}
