// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { accessSync, constants, statSync } from 'node:fs';
import { posix, win32 } from 'node:path';

// The working directory can be the installation media or a directory of operator-supplied files.
// In particular, never let Windows search it for the program that receives a new bearer on stdin.
const drivePath = /^[a-z]:[\\/]/i;

export function systemPowerShell(root = process.env.SystemRoot) {
  if (!root || !drivePath.test(root)) throw new Error('An absolute Windows system directory is required.');
  return win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** @param {string} search */
export function openSslPaths(search, windows = process.platform === 'win32') {
  const path = windows ? win32 : posix;
  return search.split(path.delimiter).flatMap((entry) => {
    const dir = windows ? entry.replace(/^"([^"]+)"$/, '$1') : entry;
    if (windows ? !drivePath.test(dir) : !path.isAbsolute(dir)) return [];
    return [path.join(dir, windows ? 'openssl.exe' : 'openssl')];
  });
}

export function systemOpenSsl() {
  const search = process.env.PATH ?? (process.platform === 'win32' ? '' : '/usr/bin:/bin');
  for (const file of openSslPaths(search)) {
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // Continue to the next installed location on PATH.
    }
  }
  throw new Error('OpenSSL is required on an absolute PATH entry to verify office certificates');
}
