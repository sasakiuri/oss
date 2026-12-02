// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const officeModules = ['json', 'clerk-attribution', 'node-tls-identity', 'source-time'];
export const officeContracts = ['wire.schema.json', 'operation-registry.json', 'resource-registry.json'];

export function officeProtocol() {
  const names = [...officeModules, ...officeContracts.map((name) => 'contracts/' + name)];
  const sources = names.map((name) => [name, new URL(import.meta.resolve('@sasakiuri/saika-protocol/v3/' + name))]);
  const manifest = new URL(
    '../../package.json',
    import.meta.resolve('@sasakiuri/saika-protocol/v3/contracts/wire.schema.json'),
  );
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const files = Object.fromEntries(
    [['package.json', manifest], ...sources].map(([name, url]) => [name, sha256(readFileSync(url))]),
  );
  return { files, sha256: sha256(JSON.stringify(files)) };
}

export function requireOfficeProtocol(expected) {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error('Expected the approved office protocol SHA-256.');
  if (officeProtocol().sha256 !== expected)
    throw new Error('The installed office protocol differs from the approved SHA-256.');
}
