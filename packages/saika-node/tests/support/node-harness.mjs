// SPDX-License-Identifier: Apache-2.0
// HTTP test harness for a running Saika Node.
//
// `startTestNode(t)` writes TLS material, a configuration, `grants.json` and `approvals.json` into a
// private work directory (`testDirectory`), starts the service with `startNode` and stops it after the
// test. Each test gets its own ledger, so HTTP scenarios run independently of each other:
//
//   const node = await startTestNode(t);
//   node.saveGrants({ ...node.grant, permission: 'case-clerk' });
//   const reply = await node.send(node.command('RecordCaseReceipt', payload));
//
// `call` sends one mutual-TLS request and returns `{ status, body }` (JSON bodies parsed, other bodies as a
// Buffer, and upload state headers as `headers`). The configuration is a mutable object: change a field and
// call `start(mode)` or `restart()` to apply it. `client` selects the client certificate directory and bearer
// token. `meetingWorld` (support/meeting-world.mjs) adds an adopted rule edition with appointed officials;
// `inspectRestored` (support/restored-host.mjs) serves a restored copy of the ledger for read-only inspection.
import { randomBytes, randomUUID, createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { join } from 'node:path';

import { startNode } from '../../src/main.mjs';

import { certificates } from './certificates.mjs';
import { testDirectory } from './work-dir.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * Sends one HTTPS request to a Node's v3 API.
 * @param {{ port: number, directory: string, bearer: string }} client CA, key and certificate files are read
 *   from `directory`.
 * @param {string} method
 * @param {string} path Path below `/api/v3`.
 * @param {string | Buffer | null} [body]
 * @param {Record<string, string>} [headers]
 * @param {boolean | string} [cert] `false` omits the client certificate; a string names another identity.
 * @returns {Promise<{ status: number, body: any, headers?: import('node:http').IncomingHttpHeaders }>}
 */
export function httpsCall({ port, directory, bearer }, method, path, body, headers = {}, cert = true) {
  const identity = typeof cert === 'string' ? cert : 'client';
  return new Promise((resolve, reject) => {
    const req = request(
      {
        agent: false,
        method,
        hostname: '127.0.0.1',
        port,
        path: '/api/v3' + path,
        ca: readFileSync(join(directory, 'ca.pem')),
        ...(cert
          ? {
              key: readFileSync(join(directory, identity + '.key')),
              cert: readFileSync(join(directory, identity + '.pem')),
            }
          : {}),
        headers: { authorization: 'Bearer ' + bearer, ...headers },
      },
      (res) => {
        const data = [];
        res.on('data', (chunk) => data.push(chunk));
        res.on('end', () => {
          const bytes = Buffer.concat(data);
          resolve({
            status: res.statusCode,
            ...(res.headers['saika-expected-size'] !== undefined && { headers: res.headers }),
            body: res.headers['content-type'] === 'application/json' ? JSON.parse(bytes) : bytes,
          });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * Starts a Node with a fresh ledger for one test.
 * @param {import('node:test').TestContext} t
 * @param {{ config?: object, mode?: 'ACTIVE' | 'RECOVERY' | 'REPLAY' | null }} [options] `config` overrides the
 *   default configuration fields; `mode: null` prepares the directory without starting the service.
 */
export async function startTestNode(t, { config: overrides = {}, mode = 'ACTIVE' } = {}) {
  /** @type {any} */
  let node;
  // Registered before the directory so the service stops before its files are removed.
  t.after(async () => {
    if (node?.server?.listening) await node.stop();
  });
  const dir = testDirectory(t, 'node');
  certificates(dir);
  const token = randomBytes(32).toString('hex');
  const workspaceId = randomUUID(),
    meetId = randomUUID();
  const filename = join(dir, 'node.json');
  const config = {
    workspaceId,
    meetId,
    profileId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    mode: 'ACTIVE',
    ca: 'ca.pem',
    key: 'server.key',
    cert: 'server.pem',
    host: '127.0.0.1',
    port: 0,
    database: 'test.db',
    grants: 'grants.json',
    authorityApprovals: 'approvals.json',
    blobQuotaBytes: 4096,
    uploadLifetimeMs: 600000,
    ...overrides,
  };
  /** The default grant: an evidence submitter bound to the harness client certificate and token. */
  const grant = {
    workspaceId,
    meetId,
    principalId: randomUUID(),
    tokenSha256: sha256(token),
    certificateFingerprint256: new X509Certificate(readFileSync(join(dir, 'client.pem'))).fingerprint256,
    permission: 'evidence-submitter',
    validFrom: new Date(Date.now() - 1000).toISOString(),
    validUntil: new Date(Date.now() + 600000).toISOString(),
  };
  node = {
    dir,
    filename,
    config,
    token,
    grant,
    /** @type {import('node:https').Server | undefined} */
    server: undefined,
    client: { directory: dir, bearer: token },
    /** Writes the configuration with `mode` and starts the service. */
    async start(startMode = config.mode) {
      writeFileSync(filename, JSON.stringify({ ...config, mode: startMode }));
      node.server = startNode(filename);
      await once(node.server, 'listening');
    },
    async stop() {
      const stopped = once(node.server, 'close');
      node.server.close();
      await stopped;
    },
    async restart(restartMode) {
      await node.stop();
      await node.start(restartMode);
    },
    /** @param {...object} grants */
    saveGrants: (...grants) => writeFileSync(join(dir, 'grants.json'), JSON.stringify(grants)),
    /** @param {...object} pins Local approvals for `authority-registrar` and other approving permissions. */
    approve: (...pins) => writeFileSync(join(dir, 'approvals.json'), JSON.stringify(pins)),
    /** @type {(method: string, path: string, body?: string | Buffer | null, headers?: Record<string, string>, cert?: boolean | string) => ReturnType<typeof httpsCall>} */
    call: (method, path, body, headers, cert) =>
      httpsCall({ port: node.server.address().port, ...node.client }, method, path, body, headers, cert),
    /** @param {object} cmd */
    send: (cmd) => node.call('POST', '/commands', JSON.stringify(cmd), { 'content-type': 'application/json' }),
    /**
     * Writes an office client enrollment (src/office-client.mjs) for the harness client certificate and token,
     * as used by the command-line desks. Save a grant for `principalId` before using it.
     */
    enrollment(name = 'enrollment', principalId = grant.principalId) {
      writeFileSync(join(dir, name + '.token'), token, { mode: 0o600 });
      const file = join(dir, name + '.json');
      const profile = {
        origin: 'https://127.0.0.1:' + node.server.address().port,
        workspaceId,
        meetId,
        principalId,
        caFile: 'ca.pem',
        keyFile: 'client.key',
        certificateFile: 'client.pem',
        bearerTokenFile: name + '.token',
      };
      writeFileSync(file, JSON.stringify(profile), { mode: 0o600 });
      return file;
    },
    /** A v3 command envelope for this workspace with a fresh command and target ID. */
    command: (operation, payload) => ({
      schemaVersion: '3.0',
      operation,
      commandId: randomUUID(),
      targetId: randomUUID(),
      workspaceId,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      payload,
    }),
  };
  node.saveGrants(grant);
  node.approve();
  if (mode) await node.start(mode);
  return node;
}
