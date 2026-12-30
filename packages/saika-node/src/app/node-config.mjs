// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { dirname, resolve } from 'node:path';

import { readKeyMaterial } from '../ledger/local-file.mjs';
import { readVenueRecordKeys } from '../records/results/venue-record-signatures.mjs';
import { readVenueConfig } from '../venue-sync/venue-config.mjs';
import { validateRecord } from '../wire.mjs';

import { readAccessJson } from './access-json.mjs';
import { requireListenerAddress } from './office-runtime.mjs';

/**
 * The ledger settings used by the service, the personal profile and direct store callers.
 * Feature sections are opaque here unless the store reads them itself.
 * @typedef {{
 *   workspaceId: string,
 *   meetId: string,
 *   database: string,
 *   mode: string,
 *   nodeId?: string,
 *   ownerEpoch?: string,
 *   profileId?: string,
 *   grants?: string,
 *   blobQuotaBytes?: number,
 *   blobOwnerQuotaBytes?: number,
 *   uploadLifetimeMs?: number,
 *   archiveQuarantineLimits?: { perVenue: number, total: number },
 *   recoverySourceIdentity?: { profileId?: unknown, publicKeySha256?: unknown },
 *   scheduledRuns?: unknown,
 *   venueResultRegisters?: unknown,
 *   meetCloseout?: unknown,
 *   venueSync?: unknown,
 * }} StoreConfig
 *
 * @typedef {Pick<StoreConfig, 'workspaceId' | 'meetId'> & {
 *   profileId: string,
 *   mode: 'ACTIVE' | 'RECOVERY' | 'REPLAY',
 *   grants: string,
 *   authorityApprovals?: string,
 * }} HttpConfig
 *
 * A records office service configuration after its identifiers, local files and limits have been checked.
 * @typedef {StoreConfig & HttpConfig & {
 *   host: string,
 *   port: number,
 *   blobQuotaBytes: number,
 *   uploadLifetimeMs: number,
 *   cert: string,
 *   key: string,
 *   ca: string,
 * }} NodeConfig
 * @typedef {{ cert: Buffer, key: Buffer, ca: Buffer }} NodeTls
 * @typedef {{ config: NodeConfig, tls: NodeTls }} ServiceStartup
 * @typedef {{ config: { profile: 'solo' } & Record<string, unknown> }} PersonalStartup
 */

function readConfiguration(filename) {
  try {
    return readAccessJson(filename);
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

/** Validate the service settings before reading any referenced file. */
function requireServiceSettings(config) {
  for (const key of ['workspaceId', 'meetId', 'profileId']) validateRecord('Id', config[key]);
  if (config.nodeId !== undefined || config.ownerEpoch !== undefined) {
    validateRecord('Id', config.nodeId);
    validateRecord('Id', config.ownerEpoch);
  }
  if (!['ACTIVE', 'RECOVERY', 'REPLAY'].includes(config.mode)) throw new Error('Invalid mode.');
  requireListenerAddress(config.host, config.port);
  if (
    !Number.isSafeInteger(config.blobQuotaBytes) ||
    config.blobQuotaBytes < 1 ||
    !Number.isSafeInteger(config.uploadLifetimeMs) ||
    config.uploadLifetimeMs < 1 ||
    !Number.isFinite(new Date(Date.now() + config.uploadLifetimeMs).getTime())
  )
    throw new Error('Specify a positive storage quota and a valid upload lifetime.');
}

/**
 * @param {string} path
 * @param {string} label
 * @returns {Buffer}
 */
function readTlsFile(path, label) {
  try {
    return readKeyMaterial(path);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'EACCES') throw error;
    error.message =
      `${label} is unavailable. ${error.message}\n` +
      'Preserve the existing ledger with node packages/saika-node/src/archive.mjs create DATABASE NEW_DIRECTORY. ' +
      'Follow the local recovery procedure. Service access requires an authorized administrator and valid credentials.';
    throw error;
  }
}

function resolveMeetCloseout(base, files) {
  const local = (name) => {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Specify the local meet closeout files.');
    return resolve(base, name);
  };
  return {
    archiveDirectory: local(files.archiveDirectory),
    statementFile: local(files.statementFile),
    custodianPublicKeyFile: local(files.custodianPublicKeyFile),
    originalFiles: (files.originalFiles ?? []).map(local),
  };
}

function resolvePublicationSource(base, source, meetId) {
  if (
    source.meetId !== meetId ||
    typeof source.database !== 'string' ||
    !source.database ||
    typeof source.fileIdentity !== 'string' ||
    !/^\d+:\d+:\d+$/.test(source.fileIdentity)
  )
    throw new Error('Register the Director publication source with publication-source.mjs.');
  return { database: resolve(base, source.database), fileIdentity: source.fileIdentity };
}

/** Read-only modes retain the original optional settings and never open these files. */
function resolveActiveSettings(config, base, localFile) {
  if (config.meetCloseout) config.meetCloseout = resolveMeetCloseout(base, config.meetCloseout);
  if (config.directorPublicationSource)
    config.directorPublicationSource = resolvePublicationSource(base, config.directorPublicationSource, config.meetId);
  if (config.venueSync !== undefined) config.venueSync = readVenueConfig(localFile('venueSync'), config);
  if (config.venueRecordExchange) config.venueRecordKeys = readVenueRecordKeys(base, config);
}

/**
 * Reads the service configuration, checks it and resolves its local files, and reads the TLS certificate, key
 * and CA. A personal profile (`profile: "solo"`) is returned as read; solo.mjs checks it.
 * @param {string} filename
 * @returns {ServiceStartup | PersonalStartup}
 */
export function readNodeConfig(filename) {
  const config = readConfiguration(filename);
  if (config.plugins !== undefined && !(Array.isArray(config.plugins) && config.plugins.length === 0))
    throw new Error(
      'External plugins are disabled. Retain the package and its review request as office exhibits. Start with the approved configuration.',
    );
  if (config.profile === 'solo') return { config };
  requireServiceSettings(config);
  const base = dirname(resolve(filename));
  const localFile = (key) => {
    if (typeof config[key] !== 'string' || !config[key]) throw new Error(`Missing ${key}.`);
    return resolve(base, config[key]);
  };
  const tls = {
    cert: readTlsFile(localFile('cert'), 'TLS certificate'),
    key: readTlsFile(localFile('key'), 'TLS private key'),
    ca: readTlsFile(localFile('ca'), 'TLS CA certificate'),
  };
  config.database = localFile('database');
  config.grants = localFile('grants');
  if (config.authorityApprovals !== undefined) config.authorityApprovals = localFile('authorityApprovals');
  if (config.mode === 'ACTIVE') resolveActiveSettings(config, base, localFile);
  return { config: Object.freeze(config), tls };
}
