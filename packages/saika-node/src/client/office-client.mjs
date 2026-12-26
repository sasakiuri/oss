// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { request } from 'node:https';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { nodeRequestOptions, readNodeCredentials } from '@sasakiuri/saika-protocol/v3-node/node-credentials';
import {
  checkClientCertificateTime,
  peerCertificateTimeProblem,
  serverIdentityOptions,
} from '@sasakiuri/saika-protocol/v3-node/tls-identity';

import { readCommand, validateRecord, wireRecordLimit } from '../wire.mjs';

export const officeBlobLimit = 512 * 1024 * 1024;

export async function readLocalRecord(filename) {
  const file = await open(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error('Expected a local JSON file.');
    const bytes = Buffer.alloc(wireRecordLimit + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) return bytes.subarray(0, offset);
      offset += bytesRead;
    }
    throw new Error('The local JSON file exceeds the wire size limit.');
  } finally {
    await file.close();
  }
}

function heldUploadReport(headers, receivedSize, receivedDigest) {
  const uploadState = headers['saika-upload-state'];
  const expectedDigest = validateRecord('Digest', headers['saika-expected-digest']);
  const expectedSize = validateRecord('Counter', headers['saika-expected-size']);
  if (
    !['OPEN', 'CANCELLED', 'VERIFIED', 'FAILED'].includes(uploadState) ||
    headers['content-length'] !== String(receivedSize) ||
    Number(expectedSize) > officeBlobLimit ||
    receivedSize > Number(expectedSize)
  )
    throw new Error('The held upload response has inconsistent state or size.');
  if (uploadState === 'VERIFIED' && (receivedDigest !== expectedDigest || String(receivedSize) !== expectedSize))
    throw new Error('Archived bytes failed digest verification.');
  return { uploadState, expectedDigest, expectedSize, receivedSize: String(receivedSize), receivedDigest };
}

export async function openOfficeClient(filename) {
  /** @type {any} The enrollment is checked field by field below and by its credential reader. */
  const config = parseWireJson(await readLocalRecord(filename));
  const origin = new URL(config.origin);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') throw new Error('Expected an HTTPS origin.');
  for (const field of ['workspaceId', 'meetId', 'principalId']) validateRecord('Id', config[field]);
  const identity = serverIdentityOptions(config.serverPublicKeySha256);
  const credentials = await readNodeCredentials(filename, config);
  const requestOptions = nodeRequestOptions(credentials, config.principalId, identity);

  /**
   * Sends one request to the Node and reads its response as `content` names: `json` (the default),
   * `conditional-json`, `record`, `digest`, `held` or `document`.
   * @param {string} path
   * @param {{ method?: string, body?: string | Uint8Array, headers?: Record<string, string>, content?: string,
   *   expectedDigest?: string, expectedSize?: string, writeChunk?: (chunk: Buffer) => unknown }} [options]
   * @returns {Promise<any>} The response, which the caller checks.
   */
  async function exchange(
    path,
    { method = 'GET', body, headers, content = 'json', expectedDigest, expectedSize, writeChunk } = {},
  ) {
    checkClientCertificateTime(credentials.certificate);
    const req = request(new URL('/api/v3/' + path, origin), {
      method,
      ...requestOptions,
      headers: { ...requestOptions.headers, ...headers },
    });
    req.setTimeout(30000, () => req.destroy(new Error('The connection to the Node timed out.')));
    const res = await new Promise((resolveResponse, reject) => {
      req.once('error', (error) => reject(peerCertificateTimeProblem(error) ?? error));
      req.once('response', resolveResponse);
      req.end(body);
    });
    try {
      if (content === 'conditional-json' && res.statusCode === 304)
        return { notModified: true, etag: res.headers.etag };
      const success = res.statusCode === 200;
      const data = success && !['json', 'conditional-json'].includes(content);
      if (res.headers['content-type']?.split(';')[0] !== (data ? 'application/octet-stream' : 'application/json'))
        throw new Error('Unexpected Node response type.');
      const hash = data ? createHash('sha256') : null;
      const digestOnly = success && (content === 'digest' || content === 'held');
      const toFile = success && content === 'document';
      if (toFile && (typeof writeChunk !== 'function' || res.headers['content-length'] !== expectedSize))
        throw new Error('The archived document size differs from the candidate.');
      const chunks = [];
      let size = 0;
      for await (const part of res) {
        size += part.length;
        if (size > (toFile ? Number(expectedSize) : digestOnly ? officeBlobLimit : wireRecordLimit))
          throw new Error('Node response too large.');
        hash?.update(part);
        if (toFile) await writeChunk(part);
        else if (!digestOnly) chunks.push(part);
      }
      if (data) {
        const receivedDigest = 'sha256:' + hash.digest('hex');
        if (content === 'held') return heldUploadReport(res.headers, size, receivedDigest);
        if (receivedDigest !== expectedDigest) throw new Error('Archived bytes failed digest verification.');
      }
      if (toFile && String(size) !== expectedSize) throw new Error('Incomplete candidate document.');
      if (toFile || (success && content === 'digest')) return;
      /** @type {any} A refusal is checked as a Problem below; the caller checks a response. */
      const value = parseWireJson(Buffer.concat(chunks, size));
      if (!success) {
        validateRecord('Problem', value);
        const recovery =
          res.statusCode === 403 && value.code === 'ACCESS_DENIED'
            ? ' Check the enrollment for this certificate and account before retrying.'
            : '';
        throw Object.assign(
          new Error(
            `Node declined the request (HTTP ${res.statusCode}, ${value.code}).` +
              (value.requiredAction ? ' ' + value.requiredAction : recovery),
          ),
          {
            status: res.statusCode,
            code: value.code,
          },
        );
      }
      return content === 'conditional-json' ? { value, etag: res.headers.etag } : value;
    } finally {
      res.destroy();
    }
  }

  async function command(cmd, kind, expectedId) {
    const result = validateRecord(
      'CommandResult',
      await exchange('commands', {
        method: 'POST',
        body: JSON.stringify(cmd),
        headers: { 'content-type': 'application/json' },
      }),
    );
    if (
      result.commandId !== cmd.commandId ||
      result.operation !== cmd.operation ||
      result.targetId !== cmd.targetId ||
      result.phase !== 'COMMITTED' ||
      !result.resultRef ||
      result.resultRef.kind !== kind ||
      (expectedId && result.resultRef.id !== expectedId)
    )
      throw new Error('Unexpected command acknowledgement.');
    return result.resultRef.id;
  }
  return {
    origin: origin.origin,
    serverPublicKeySha256: config.serverPublicKeySha256,
    workspaceId: config.workspaceId,
    meetId: config.meetId,
    principalId: config.principalId,
    exchange,
    command,
  };
}

export async function checkEnrollment(reader) {
  const caps = await reader.exchange('capabilities');
  if (
    caps.wireMajor !== 3 ||
    caps.workspaceId !== reader.workspaceId ||
    caps.meetId !== reader.meetId ||
    caps.principalId !== reader.principalId
  )
    throw new Error('The enrollment does not match the current Node.');
  return caps;
}

/** @typedef {import('@sasakiuri/saika-protocol/v3').Command} Command */

/**
 * Reads a command file an operator reviewed: a v3 command a desk sends or checks its files against.
 * @param {string} filename
 */
export async function readReviewedCommand(filename) {
  return readCommand(await readLocalRecord(filename));
}

/**
 * Whether a reviewed command is one of `operations` and addresses the enrolled workspace. Desks refuse a command
 * that is not, each with its own message and together with its own conditions.
 * @template {Command['operation']} O
 * @param {{ workspaceId: string }} client
 * @param {Command} cmd
 * @param {readonly O[]} operations
 * @returns {cmd is Extract<Command, { operation: O }>}
 */
export function reviewedFor(client, cmd, operations) {
  return operations.includes(/** @type {O} */ (cmd.operation)) && cmd.workspaceId === client.workspaceId;
}
