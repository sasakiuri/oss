// SPDX-License-Identifier: Apache-2.0
// @ts-check
// A stand-in records office for the command-line desks, for states a real Node cannot reach quickly.
//
// `startStubOffice()` serves the v3 API over mutual TLS to the office client (src/client/office-client.mjs). It
// answers `capabilities` for each enrolled principal, refuses a command whose operation the principal's
// capabilities do not list (503 CAPABILITY_UNAVAILABLE, as a Node does), keeps the upload sessions of the desks'
// originals (BeginBlobUpload, PUT content, CompleteBlobUpload) and answers every other request from the replies a
// test sets. Every request is recorded, so a test can pin what a desk sends:
//
//   const office = await startStubOffice();
//   const desk = office.enroll('desk', { supportedCommands: ['CancelJob'] });
//   office.reply('resources/jobs/' + jobId + '/progress', wireSample('CandidateJobProgress', { ... }));
//   office.accept('CancelJob', 'jobs', jobId);
//   ... await resultCandidateDesk('cancel', { enrollment: desk.file, command: office.file('cmd.json', cmd) });
//   assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands CancelJob', 'GET resources/jobs/...']);
//
// `wireSample(kind, fields)` builds a valid wire record of `kind` from its schema with `fields` merged in.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import schema from '@sasakiuri/saika-protocol/v3/contracts/wire.schema.json' with { type: 'json' };

import { readCommand, resourceRef, validateRecord } from '../../src/wire.mjs';

import { certificates } from './certificates.mjs';
import { workDirectory } from './work-dir.mjs';

/** @param {string | Uint8Array} bytes */
export const sha256 = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

/** @type {Record<string, () => unknown>} */
const shared = {
  Id: () => randomUUID(),
  Digest: () => sha256(randomUUID()),
  Timestamp: () => new Date().toISOString(),
  Counter: () => '0',
  PositiveCounter: () => '1',
};
/** @type {Record<string, () => string>} */
const patterns = {
  '^[A-Za-z0-9_-]{86}$': () => 'A'.repeat(86),
  '^/api/v3/blob-uploads/[0-9a-f-]{36}/content$': () => `/api/v3/blob-uploads/${randomUUID()}/content`,
  '^\\d{4}-\\d{2}-\\d{2}T(?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d(?:\\.\\d{1,3})?)?$': () => '2026-12-01T10:00',
  '^[+-](?:[01]\\d|2[0-3]):[0-5]\\d(?::[0-5]\\d)?$': () => '+09:00',
};

/**
 * The smallest value of a schema node: required properties only, the fewest array items, the first constant
 * or enum value and, among alternatives, null when allowed, else the first.
 * @param {any} node
 * @returns {any}
 */
function smallest(node) {
  if (node.$ref) {
    const name = node.$ref.slice('#/$defs/'.length);
    return shared[name] ? shared[name]() : smallest(schema.$defs[name]);
  }
  if ('const' in node) return structuredClone(node.const);
  if (node.enum) return node.enum[0];
  const choices = node.anyOf ?? node.oneOf;
  if (choices) return smallest(choices.find((/** @type {any} */ c) => c.type === 'null') ?? choices[0]);
  if (node.allOf) return Object.assign({}, ...node.allOf.map(smallest));
  if (node.type === 'null') return null;
  if (node.type === 'boolean') return false;
  if (node.type === 'integer') return node.minimum ?? 0;
  if (node.type === 'array') return Array.from({ length: node.minItems ?? 0 }, () => smallest(node.items));
  if (node.type === 'string') {
    if (node.format === 'date-time') return new Date().toISOString();
    if (node.format === 'date') return '2026-12-01';
    return patterns[node.pattern]?.() ?? 'x'.repeat(Math.max(node.minLength ?? 1, 1));
  }
  return Object.fromEntries(
    (node.required ?? []).map((/** @type {string} */ key) => [key, smallest(node.properties?.[key] ?? {})]),
  );
}

/**
 * Merges `fields` into `value`: plain objects field by field, anything else replaced.
 * @param {any} value
 * @param {any} fields
 * @returns {any}
 */
function merge(value, fields) {
  const plain = (/** @type {any} */ v) =>
    v !== null && typeof v === 'object' && !Array.isArray(v) && !Buffer.isBuffer(v);
  if (!plain(value) || !plain(fields)) return fields;
  const result = { ...value };
  for (const [key, field] of Object.entries(fields)) result[key] = merge(value[key], field);
  return result;
}

/**
 * A valid wire record of `kind` with `fields` merged into its smallest value. Throws `Invalid KIND.` when the
 * result does not validate. `kind` may name a part of a definition, such as `VenueResultPage/properties/rows/items`,
 * which is validated only as part of its record.
 * @param {string} kind
 * @param {object} [fields]
 * @returns {any}
 */
export function wireSample(kind, fields = {}) {
  const [name, ...path] = kind.split('/');
  const value = merge(smallest(path.reduce((node, key) => node[key], schema.$defs[name])), fields);
  return path.length ? value : validateRecord(/** @type {any} */ (name), value);
}

/** A JSON reply with an HTTP status other than 200. */
class Problem {
  /**
   * @param {number} status
   * @param {string} code
   */
  constructor(status, code) {
    this.status = status;
    this.code = code;
  }
}

/**
 * Starts the stub office on 127.0.0.1. Call `close()` after the file's tests and `reset()` between tests.
 */
export async function startStubOffice() {
  const dir = workDirectory('stub-office');
  certificates(dir);
  const read = (/** @type {string} */ name) => readFileSync(join(dir, name));
  const token = randomBytes(32).toString('hex');
  writeFileSync(join(dir, 'token'), token);
  const workspaceId = randomUUID(),
    meetId = randomUUID();
  /** @type {Map<string, any>} capabilities by principal */
  const principals = new Map();
  /** @type {Map<string, any>} */
  const replies = new Map();
  /** @type {Map<string, any>} */
  const sessions = new Map();
  /** @type {{ principalId: string, method: string, path: string, command?: any }[]} */
  const requests = [];

  /**
   * @param {{ principalId: string, method: string, path: string, command?: any }} request
   * @param {Buffer} body
   */
  function answer(request, body) {
    const { principalId, method, path } = request;
    if (path === 'capabilities') return principals.get(principalId) ?? new Problem(403, 'ACCESS_DENIED');
    if (method === 'POST' && path === 'commands') {
      const cmd = JSON.parse(body.toString('utf8'));
      request.command = cmd;
      if (!principals.get(principalId)?.supportedCommands.includes(cmd.operation))
        return new Problem(503, 'CAPABILITY_UNAVAILABLE');
      const ref = (/** @type {string} */ kind, /** @type {string} */ id) => ({
        commandId: cmd.commandId,
        operation: cmd.operation,
        targetId: cmd.targetId,
        phase: 'COMMITTED',
        resultRef: resourceRef(kind, id),
        replayed: false,
      });
      const { uploadId } = cmd.payload;
      if (cmd.operation === 'BeginBlobUpload') {
        const { expectedDigest, expectedSize, mediaType } = cmd.payload;
        sessions.set(uploadId, {
          mediaType,
          bytes: [],
          session: {
            uploadId,
            expectedDigest,
            expectedSize,
            acceptedOffset: '0',
            maximumChunkBytes: 1048576,
            state: 'OPEN',
            expiresAt: cmd.expiresAt,
            contentPath: `/api/v3/blob-uploads/${uploadId}/content`,
          },
        });
        return ref('blob-uploads', uploadId);
      }
      if (cmd.operation === 'CompleteBlobUpload') {
        const upload = sessions.get(uploadId);
        if (sha256(Buffer.concat(upload.bytes)) === upload.session.expectedDigest) upload.session.state = 'VERIFIED';
        return ref('blob-uploads', uploadId);
      }
      const accepted = replies.get('command ' + cmd.operation);
      return accepted ? ref(accepted.kind, accepted.id ?? cmd.targetId) : new Problem(404, 'NOT_FOUND');
    }
    const [, uploadId] = /^(?:resources\/)?blob-uploads\/([^/]+)/.exec(path) ?? [];
    if (uploadId) {
      const upload = sessions.get(uploadId);
      if (method === 'PUT') {
        upload.bytes.push(body);
        upload.session.acceptedOffset = String(Buffer.concat(upload.bytes).length);
      }
      return upload.session;
    }
    const reply = replies.has(path) ? replies.get(path) : new Problem(404, 'NOT_FOUND');
    return typeof reply === 'function' ? reply({ principalId, path }) : reply;
  }

  const server = createServer(
    {
      ca: read('ca.pem'),
      cert: read('server.pem'),
      key: read('server.key'),
      requestCert: true,
      rejectUnauthorized: true,
    },
    async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const principalId = String(req.headers['if-saika-principal']);
      const path = String(req.url).replace(/^\/api\/v3\//, '');
      const request = { principalId, method: String(req.method), path };
      requests.push(request);
      const value = answer(request, Buffer.concat(chunks));
      if (Buffer.isBuffer(value)) {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': value.length });
        return res.end(value);
      }
      const problem = value instanceof Problem;
      const body = problem
        ? { code: value.code, message: value.code, retryable: false, correlationId: randomUUID() }
        : value;
      res.writeHead(problem ? value.status : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    },
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());

  const office = {
    dir,
    workspaceId,
    meetId,
    requests,
    /** Uploaded originals by upload ID: the media type and bytes the desk sent. */
    uploads: sessions,
    /**
     * Writes an enrollment for a new principal of this office (or of `workspaceId` and `meetId` when given) and
     * registers its capabilities: ACTIVE, the listed `supportedCommands` (none by default) and any other field.
     * With `principalId`, the enrollment is another file for that principal, whose capabilities it replaces.
     * @param {string} name
     * @param {Record<string, any>} [fields]
     */
    enroll(name, { principalId = randomUUID(), ...fields } = {}) {
      const caps = {
        wireMajor: 3,
        workspaceId,
        meetId,
        principalId,
        profileId: randomUUID(),
        personId: randomUUID(),
        mode: 'ACTIVE',
        supportedCommands: [],
        ...fields,
      };
      principals.set(principalId, caps);
      const file = office.file(name + '-' + principalId + '.json', {
        origin: 'https://127.0.0.1:' + address.port,
        workspaceId: caps.workspaceId,
        meetId: caps.meetId,
        principalId,
        caFile: 'ca.pem',
        keyFile: 'client.key',
        certificateFile: 'client.pem',
        bearerTokenFile: 'token',
      });
      return { file, principalId, caps };
    },
    /**
     * Sets the reply to a request for `path` (below /api/v3/, with its query): a JSON value, a Buffer served as
     * bytes, or a function of `{ principalId, path }` that returns one of these. Other paths are not found.
     * @param {string} path
     * @param {any} value
     */
    reply(path, value) {
      replies.set(path, value);
    },
    /**
     * Commits commands of `operation` with a result reference to `kind` and `id` (by default the target ID).
     * @param {string} operation
     * @param {string} kind
     * @param {string} [id]
     */
    accept(operation, kind, id) {
      replies.set('command ' + operation, { kind, id });
    },
    /** The requests received, as `METHOD path`, with the operation of each command. */
    sent: () => requests.map((r) => `${r.method} ${r.path}` + (r.command ? ' ' + r.command.operation : '')),
    /** The command bodies received. */
    commands: () => requests.filter((r) => r.command).map((r) => r.command),
    /**
     * A reviewed command file's content: the protocol's shape fixture for `operation` in this workspace with a
     * new command and target ID, and `fields` merged in.
     * @param {string} operation
     * @param {object} [fields]
     * @returns {any}
     */
    command(operation, fields = {}) {
      const { value } = fixtures.find((f) => f.operation === operation);
      const cmd = merge(value, {
        workspaceId,
        commandId: randomUUID(),
        targetId: randomUUID(),
        expiresAt: new Date(Date.now() + 600000).toISOString(),
        ...fields,
      });
      return readCommand(Buffer.from(JSON.stringify(cmd)));
    },
    /**
     * Writes `value` (JSON, or the bytes of a string or Buffer) to `name` in the office directory.
     * @param {string} name
     * @param {any} value
     */
    file(name, value) {
      const file = join(dir, name);
      writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
      return file;
    },
    /** Forgets the replies, requests and uploads of the previous test. */
    reset() {
      replies.clear();
      sessions.clear();
      requests.length = 0;
    },
    async close() {
      server.close();
      await once(server, 'close');
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return office;
}
