// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Private output directories for archives, restored ledgers, reports and staged updates. A directory is produced
// in a private staging directory next to its destination and published in one step, so a reader never sees a
// partial directory and an existing destination is never replaced. Files are created owner-only and flushed.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

/**
 * The SHA-256 (hex) and size of a file, read as a stream.
 * @param {string} file
 */
export async function digestFile(file) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { sha256: hash.digest('hex'), bytes };
}

/** @param {string} dir */
async function syncDirectory(dir) {
  // Windows does not expose POSIX directory fsync. Files are flushed before publication on all platforms.
  if (process.platform === 'win32') return;
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** @param {string} file */
export async function syncFile(file) {
  const handle = await open(file, 'r+');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

// Create the Windows staging root with a protected DACL at creation. Both files and directories inherit it.
// Directory.Move publishes the whole tree atomically and refuses even an empty existing destination.
const privateWindowsDirectory = `
  $ErrorActionPreference = 'Stop'
  $stage = $env:SAIKA_ARCHIVE_STAGE
  $target = $env:SAIKA_ARCHIVE_DESTINATION
  if ($target) {
    try { [IO.Directory]::Move($stage, $target) }
    catch {
      if ([IO.Directory]::Exists($target) -or [IO.File]::Exists($target)) { exit 17 }
      throw
    }
    exit 0
  }
  if ([IO.Directory]::Exists($stage) -or [IO.File]::Exists($stage)) { exit 17 }
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetOwner($sid)
  $acl.SetAccessRuleProtection($true, $false)
  $inheritance = [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit'
  $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', $inheritance, 'None', 'Allow'))
  $folder = [IO.Directory]::CreateDirectory($stage, $acl)
  try {
    $actual = $folder.GetAccessControl()
    $type = [Security.Principal.SecurityIdentifier]
    $rules = @($actual.GetAccessRules($true, $true, $type))
    if (($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or !$actual.AreAccessRulesProtected -or
        $actual.GetOwner($type).Value -ne $sid.Value -or $rules.Count -ne 1 -or
        $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow' -or
        $rules[0].InheritanceFlags -ne $inheritance -or $rules[0].PropagationFlags -ne 'None' -or
        $rules[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl) {
      throw 'The destination does not enforce an owner-only directory ACL.'
    }
  } catch {
    $folder.Delete($false)
    throw
  }
`;

/**
 * @param {string} stage
 * @param {string} [destination]
 */
async function windowsDirectory(stage, destination = '') {
  try {
    await promisify(execFile)(
      join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(privateWindowsDirectory, 'utf16le').toString('base64'),
      ],
      {
        windowsHide: true,
        env: { ...process.env, SAIKA_ARCHIVE_STAGE: stage, SAIKA_ARCHIVE_DESTINATION: destination },
      },
    );
  } catch (error) {
    if (error.code === 17) throw Object.assign(new Error('Archive destination already exists'), { code: 'EEXIST' });
    throw new Error('Could not create or publish a private Windows archive directory', { cause: error });
  }
}

/**
 * Produces a new private directory `destination` whose contents `produce(files)` writes into `files`, which
 * becomes `destination/subdirectory`. Refuses an existing destination with `code: 'EEXIST'`.
 * @template T
 * @param {string} destination
 * @param {string} subdirectory
 * @param {(files: string) => Promise<T>} produce
 * @returns {Promise<T>}
 */
export async function publishDirectory(destination, subdirectory, produce) {
  const target = resolve(destination);
  const parent = dirname(target);
  const windows = process.platform === 'win32';
  const stage = windows
    ? join(parent, '.saika-archive-' + randomUUID())
    : await mkdtemp(join(parent, '.saika-archive-'));
  if (windows) await windowsDirectory(stage);
  let reserved = false;
  try {
    const files = windows ? join(stage, subdirectory) : stage;
    if (windows) await mkdir(files);
    const result = await produce(files);
    if (windows) {
      await windowsDirectory(stage, target);
    } else {
      await syncDirectory(stage);
      await mkdir(target, { mode: 0o700 });
      reserved = true;
      await rename(stage, join(target, subdirectory));
      await syncDirectory(target);
      await syncDirectory(parent);
    }
    return result;
  } catch (error) {
    if (reserved) await rm(target, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/**
 * Writes `value` as indented JSON to a new owner-only file and flushes it.
 * @param {string} path
 * @param {unknown} value
 */
export async function writePrivateJson(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await syncFile(path);
}
