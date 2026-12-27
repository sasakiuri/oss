// SPDX-License-Identifier: Apache-2.0
import { randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

export interface VistaCredentials {
  sourceId: string;
  secret: string;
}

/** Pairing credentials stay on the owning device; never include them in discovery or URLs. */
export function loadVistaCredentials(filePath: string): VistaCredentials {
  const current = readCredentials(filePath);
  if (current) return current;
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const value = { sourceId: randomUUID(), secret: randomBytes(32).toString('base64url') };
  if (writeCredentials(filePath, value, 'create')) return value;
  const winner = readCredentials(filePath);
  if (!winner) throw new Error('Vista credentials disappeared during initialization');
  return winner;
}

function readCredentials(filePath: string): VistaCredentials | undefined {
  const entry = lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
  if (!entry) return undefined;
  if (!entry.isFile() || entry.nlink !== 1n) throw new Error('Vista credentials must be a single regular file');
  const file = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(file, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== entry.dev || opened.ino !== entry.ino) {
      throw new Error('Vista credentials changed while opening');
    }
    const value = parseCredentials(readFileSync(file, 'utf8'));
    fchmodSync(file, 0o600);
    return value;
  } finally {
    closeSync(file);
  }
}

function parseCredentials(text: string): VistaCredentials {
  let value: Partial<VistaCredentials> | null;
  try {
    value = JSON.parse(text);
  } catch {
    // JSON syntax errors can quote part of the secret in a connection status message.
    throw new Error('Invalid Vista credentials');
  }
  if (
    !value ||
    typeof value.sourceId !== 'string' ||
    !value.sourceId ||
    typeof value.secret !== 'string' ||
    value.secret.length < 32
  ) {
    throw new Error('Invalid Vista credentials');
  }
  return { sourceId: value.sourceId, secret: value.secret };
}

/** Revoke every previous pairing while preserving this device's stable identity. */
export function rotateVistaCredentials(filePath: string): VistaCredentials {
  const current = loadVistaCredentials(filePath);
  const next = { sourceId: current.sourceId, secret: randomBytes(32).toString('base64url') };
  writeCredentials(filePath, next, 'replace');
  return next;
}

function writeCredentials(filePath: string, value: VistaCredentials, mode: 'create' | 'replace'): boolean {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  const file = openSync(temporary, 'wx', 0o600);
  let moved = false;
  try {
    try {
      writeFileSync(file, JSON.stringify(value));
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    if (mode === 'create') return installFirstIdentity(temporary, filePath);
    renameSync(temporary, filePath);
    moved = true;
    return true;
  } finally {
    if (!moved) unlinkSync(temporary);
  }
}

/** Publish a complete first identity without replacing one created concurrently. */
function installFirstIdentity(temporary: string, filePath: string): boolean {
  try {
    try {
      linkSync(temporary, filePath);
    } catch (error) {
      // Some removable filesystems cannot create hard links.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EPERM' && code !== 'ENOSYS') throw error;
      copyFileSync(temporary, filePath, constants.COPYFILE_EXCL);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}
