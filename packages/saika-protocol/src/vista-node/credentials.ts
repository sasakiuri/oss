// SPDX-License-Identifier: Apache-2.0
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface VistaCredentials {
  sourceId: string;
  secret: string;
}

/** Pairing credentials stay on the owning device; never include them in discovery or URLs. */
export function loadVistaCredentials(filePath: string): VistaCredentials {
  if (existsSync(filePath)) {
    const value = JSON.parse(readFileSync(filePath, 'utf8')) as VistaCredentials;
    if (
      typeof value.sourceId !== 'string' ||
      !value.sourceId ||
      typeof value.secret !== 'string' ||
      value.secret.length < 32
    ) {
      throw new Error('Invalid Vista credentials');
    }
    chmodSync(filePath, 0o600);
    return value;
  }
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const value = { sourceId: randomUUID(), secret: randomBytes(32).toString('base64url') };
  writeCredentials(filePath, value);
  return value;
}

/** Revoke every previous pairing while preserving this device's stable identity. */
export function rotateVistaCredentials(filePath: string): VistaCredentials {
  const current = loadVistaCredentials(filePath);
  const next = { sourceId: current.sourceId, secret: randomBytes(32).toString('base64url') };
  writeCredentials(filePath, next);
  return next;
}

function writeCredentials(filePath: string, value: VistaCredentials): void {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flush: true });
  renameSync(temporary, filePath);
}
