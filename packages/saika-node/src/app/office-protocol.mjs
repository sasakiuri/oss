// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const officeContracts = ['wire.schema.json', 'operation-registry.json', 'resource-registry.json'];

/** The office SDK modules are the protocol package's named `./v3/*` and `./v3-node/*` exports. */
export function officeModules(exports) {
  return Object.entries(exports)
    .filter(([name, target]) => typeof target === 'string' && /^\.\/v3(?:-node)?\/[a-z-]+$/.test(name))
    .map(([name]) => name.slice(2))
    .sort();
}

/** Digest of the runtime files the office SDK loads, keyed by package subpath. The manifest itself is not hashed. */
export function officeProtocol() {
  const resolve = (subpath) => new URL(import.meta.resolve('@sasakiuri/saika-protocol/' + subpath));
  const manifest = JSON.parse(
    readFileSync(new URL('../../package.json', resolve('v3/contracts/wire.schema.json')), 'utf8'),
  );
  const names = [...officeModules(manifest.exports), ...officeContracts.map((name) => 'v3/contracts/' + name)];
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const files = Object.fromEntries(names.map((name) => [name, sha256(readFileSync(resolve(name)))]));
  return { files, sha256: sha256(JSON.stringify(files)) };
}

export function requireOfficeProtocol(expected) {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('Expected the approved office protocol SHA-256.');
  if (officeProtocol().sha256 !== expected)
    throw new Error('The installed office protocol differs from the approved SHA-256.');
}
