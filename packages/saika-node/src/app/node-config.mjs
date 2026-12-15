// SPDX-License-Identifier: MIT
// @ts-check
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { readVenueRecordKeys } from '../records/results/venue-record-signatures.mjs';
import { readVenueConfig } from '../venue-sync/wire.mjs';
import { validateRecord } from '../wire.mjs';

/**
 * A records office service configuration after readNodeConfig: identifiers checked and local paths resolved
 * against the configuration file. Sections not listed here are checked by the modules that use them.
 * @typedef {{
 *   workspaceId: string,
 *   meetId: string,
 *   profileId: string,
 *   nodeId?: string,
 *   ownerEpoch?: string,
 *   mode: 'ACTIVE' | 'RECOVERY' | 'REPLAY',
 *   host: string,
 *   port: number,
 *   blobQuotaBytes: number,
 *   uploadLifetimeMs: number,
 *   cert: string,
 *   key: string,
 *   ca: string,
 *   database: string,
 *   grants: string,
 *   authorityApprovals?: string,
 * } & Record<string, any>} NodeConfig
 */

function readConfiguration(filename) {
  try {
    return JSON.parse(readFileSync(filename, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(
      'Configuration file is missing: ' +
        filename +
        '\nFor offline recovery, run node packages/saika-node/src/archive.mjs create DATABASE NEW_DIRECTORY. ' +
        'Verify the archive workspaceId and meetId against the retained configuration before restarting.',
    );
  }
}

/**
 * Reads the service configuration, checks it and resolves its local files, and reads the TLS certificate, key
 * and CA. A personal profile (`profile: "solo"`) is returned as read; solo.mjs checks it.
 * @param {string} filename
 * @returns {{ config: NodeConfig, tls?: { cert: Buffer, key: Buffer, ca: Buffer } }}
 */
export function readNodeConfig(filename) {
  const config = readConfiguration(filename);
  if (config.plugins !== undefined && !(Array.isArray(config.plugins) && config.plugins.length === 0))
    throw new Error(
      'External plugins are disabled. Retain the package and its review request as office exhibits. Start with the approved configuration.',
    );
  if (config.profile === 'solo') return { config };
  for (const key of ['workspaceId', 'meetId', 'profileId']) validateRecord('Id', config[key]);
  if (config.nodeId !== undefined || config.ownerEpoch !== undefined) {
    validateRecord('Id', config.nodeId);
    validateRecord('Id', config.ownerEpoch);
  }
  if (!['ACTIVE', 'RECOVERY', 'REPLAY'].includes(config.mode)) throw new Error('Invalid mode.');
  if (
    typeof config.host !== 'string' ||
    !config.host ||
    !Number.isInteger(config.port) ||
    config.port < 0 ||
    config.port > 65535
  )
    throw new Error('Specify a listening host and port.');
  if (
    !Number.isSafeInteger(config.blobQuotaBytes) ||
    config.blobQuotaBytes < 1 ||
    !Number.isSafeInteger(config.uploadLifetimeMs) ||
    config.uploadLifetimeMs < 1 ||
    !Number.isFinite(new Date(Date.now() + config.uploadLifetimeMs).getTime())
  )
    throw new Error('Specify a positive storage quota and a valid upload lifetime.');
  const base = dirname(resolve(filename));
  const localFile = (key) => {
    if (typeof config[key] !== 'string' || !config[key]) throw new Error(`Missing ${key}.`);
    return resolve(base, config[key]);
  };
  const tls = /** @type {{ cert: Buffer, key: Buffer, ca: Buffer }} */ ({});
  for (const [field, label] of [
    ['cert', 'TLS certificate'],
    ['key', 'TLS private key'],
    ['ca', 'TLS CA certificate'],
  ]) {
    const path = localFile(field);
    try {
      tls[field] = readFileSync(path);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'EACCES') throw error;
      error.message =
        `${label} is unavailable. ${error.message}\n` +
        'Preserve the existing ledger with node packages/saika-node/src/archive.mjs create DATABASE NEW_DIRECTORY. ' +
        'Follow the local recovery procedure. Service access requires an authorized administrator and valid credentials.';
      throw error;
    }
  }
  config.database = localFile('database');
  config.grants = localFile('grants');
  if (config.authorityApprovals !== undefined) config.authorityApprovals = localFile('authorityApprovals');
  if (config.meetCloseout && config.mode === 'ACTIVE') {
    const files = config.meetCloseout;
    const local = (name) => {
      if (typeof name !== 'string' || !name.trim()) throw new Error('Specify the local meet closeout files.');
      return resolve(base, name);
    };
    config.meetCloseout = {
      archiveDirectory: local(files.archiveDirectory),
      statementFile: local(files.statementFile),
      custodianPublicKeyFile: local(files.custodianPublicKeyFile),
      originalFiles: (files.originalFiles ?? []).map(local),
    };
  }
  if (config.directorPublicationSource && config.mode === 'ACTIVE') {
    const source = config.directorPublicationSource;
    if (
      source.meetId !== config.meetId ||
      typeof source.database !== 'string' ||
      !source.database ||
      typeof source.fileIdentity !== 'string' ||
      !/^\d+:\d+:\d+$/.test(source.fileIdentity)
    )
      throw new Error('Register the Director publication source with publication-source.mjs.');
    config.directorPublicationSource = { database: resolve(base, source.database), fileIdentity: source.fileIdentity };
  }
  if (config.venueSync !== undefined && config.mode === 'ACTIVE')
    config.venueSync = readVenueConfig(localFile('venueSync'), config);
  if (config.venueRecordExchange && config.mode === 'ACTIVE')
    config.venueRecordKeys = readVenueRecordKeys(base, config);
  return { config: Object.freeze(config), tls };
}
