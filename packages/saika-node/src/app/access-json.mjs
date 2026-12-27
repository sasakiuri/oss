// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readBoundedFile } from '../ledger/local-file.mjs';

const accessLimit = 64 * 1024 * 1024;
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
  const bytes = readBoundedFile(path, accessLimit);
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

/** Check the exact bytes before issuing a bearer or replacing the last usable registry. */
export function serializeGrants(grants) {
  const pretty = JSON.stringify(grants, null, 2) + '\n';
  if (Buffer.byteLength(pretty) <= accessLimit) return pretty;
  // Whitespace alone must not prevent revocation near the registry size limit.
  const compact = JSON.stringify(grants) + '\n';
  if (Buffer.byteLength(compact) > accessLimit) throw new Error('Grant file exceeds the 64 MiB size limit.');
  return compact;
}
