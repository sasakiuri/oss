// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, statfsSync } from 'node:fs';
import { basename, dirname, join, resolve, win32 } from 'node:path';

const sharedLedger =
  'The live ledger requires a local disk. Use venue synchronization to exchange records between Nodes.';
// Linux UAPI filesystem magic values for NFS, SMB, CIFS, SMB2, AFS, kAFS, NCP, Coda and Ceph.
const sharedLinuxTypes = new Set([
  0x6969, 0x517b, 0xff534d42, 0xfe534d42, 0x5346414f, 0x6b414653, 0x564c, 0x73757245, 0x00c36400,
]);
const sharedMounts = new Set([
  'nfs',
  'nfs4',
  'cifs',
  'smb3',
  'smbfs',
  'ceph',
  'afs',
  'coda',
  'ncpfs',
  'glusterfs',
  'lustre',
  '9p',
  'fuse.s3fs',
  'fuse.sshfs',
  'fuse.davfs',
  'fuse.glusterfs',
  'fuse.ceph',
  'fuse.ceph-fuse',
  'fuse.curlftpfs',
  'fuse.smbnetfs',
]);

export function checkLinuxLedgerMount(filename, type, mounts) {
  if (sharedLinuxTypes.has(Number(BigInt.asUintN(32, type)))) throw new Error(sharedLedger);
  // Mount subtypes distinguish network-backed userspace mounts from local FUSE filesystems.
  let longest = -1,
    filesystem;
  for (const row of mounts().split('\n')) {
    const parts = row.split(' - ');
    if (parts.length !== 2) continue;
    const at = parts[0].split(' ')[4].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
    if (at.length >= longest && (at === '/' || at === filename || filename.startsWith(at + '/'))) {
      longest = at.length;
      filesystem = parts[1].split(' ')[0];
    }
  }
  if (!filesystem) throw new Error('Could not identify the ledger filesystem.');
  if (sharedMounts.has(filesystem)) throw new Error(sharedLedger);
}

function windowsVolume(path) {
  // A local volume GUID can be mounted in a directory without having its own drive letter.
  if (/^\\\\[?.]\\Volume\{[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}\\/i.test(path)) return null;
  const volume = win32.parse(path.replace(/^\\\\[?.]\\(?=[a-z]:\\)/i, '')).root;
  if (!/^[a-z]:\\$/i.test(volume)) throw new Error(sharedLedger);
  return volume.toUpperCase();
}

function checkDrive(volume) {
  const type = execFileSync(
    join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '[Console]::Write([IO.DriveInfo]::new($env:SAIKA_LEDGER_VOLUME).DriveType)',
    ],
    { env: { ...process.env, SAIKA_LEDGER_VOLUME: volume }, encoding: 'utf8', windowsHide: true, timeout: 10000 },
  ).trim();
  if (type === 'Network') throw new Error(sharedLedger);
  if (!['Fixed', 'Removable', 'Ram', 'CDRom'].includes(type))
    throw new Error('Could not identify the ledger drive type.');
}

export function localLedgerPath(filename) {
  const path = resolve(filename);
  const volume = process.platform === 'win32' ? windowsVolume(path) : null;
  if (volume) checkDrive(volume);
  const exists = lstatSync(path, { throwIfNoEntry: false });
  const location = realpathSync.native(exists ? path : dirname(path));
  if (process.platform === 'linux')
    checkLinuxLedgerMount(location, statfsSync(location, { bigint: true }).type, () =>
      readFileSync('/proc/self/mountinfo', 'utf8'),
    );
  if (process.platform === 'win32') {
    const actual = windowsVolume(location);
    if (actual && actual !== volume) checkDrive(actual);
  }
  return exists ? location : join(location, basename(path));
}
