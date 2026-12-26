// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { certificatePublicKeySha256 } from '@sasakiuri/saika-protocol/v3-node/tls-identity';

/** One request the fake Node received. */
export interface DeskNodeRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: unknown;
}

/** The fake Node's answer: a JSON value, or raw bytes with their content type. */
export interface DeskNodeReply {
  readonly status?: number;
  readonly json?: unknown;
  readonly bytes?: Buffer;
  readonly type?: string;
}

export type DeskNodeRoute = (request: DeskNodeRequest) => DeskNodeReply | undefined;

function openssl(dir: string, ...args: string[]) {
  execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
}

function issue(dir: string, name: string, usage: 'serverAuth' | 'clientAuth') {
  openssl(
    dir,
    'req',
    '-new',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=' + name,
    '-keyout',
    name + '.key',
    '-out',
    name + '.csr',
  );
  writeFileSync(
    join(dir, name + '.ext'),
    'basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=' + usage + '\n',
  );
  openssl(
    dir,
    'x509',
    '-req',
    '-in',
    name + '.csr',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-days',
    '1',
    '-out',
    name + '.pem',
    '-extfile',
    name + '.ext',
  );
}

/** A certificate authority, a server certificate for 127.0.0.1, a client certificate and a bearer token. */
export function deskCredentials() {
  const dir = mkdtempSync(join(tmpdir(), 'saika-desk-'));
  openssl(
    dir,
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=Desk test authority',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
  );
  issue(dir, 'server', 'serverAuth');
  issue(dir, 'client', 'clientAuth');
  writeFileSync(join(dir, 'token'), 'a'.repeat(40) + '\n');
  return {
    dir,
    serverPublicKeySha256: certificatePublicKeySha256(readFileSync(join(dir, 'server.pem'))),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/**
 * An HTTPS server with the Node's TLS setup (client certificates required) that answers from `route`. Unrouted
 * requests get a 404 problem.
 */
export async function startDeskNode(dir: string) {
  const requests: DeskNodeRequest[] = [];
  let route: DeskNodeRoute = () => undefined;
  const read = (name: string) => readFileSync(join(dir, name));
  const server: Server = createServer(
    { key: read('server.key'), cert: read('server.pem'), ca: read('ca.pem'), requestCert: true },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const request = {
          method: req.method ?? '',
          path: req.url ?? '',
          headers: req.headers,
          body: text ? (JSON.parse(text) as unknown) : undefined,
        };
        requests.push(request);
        const reply = route(request) ?? { status: 404, json: { code: 'NOT_FOUND' } };
        const bytes = reply.bytes ?? Buffer.from(JSON.stringify(reply.json));
        res.writeHead(reply.status ?? 200, { 'content-type': reply.type ?? 'application/json' });
        res.end(bytes);
      });
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: 'https://127.0.0.1:' + (server.address() as AddressInfo).port,
    requests,
    serve(next: DeskNodeRoute) {
      route = next;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Writes an enrollment next to the credentials and returns its file name. */
export function writeEnrollment(dir: string, enrollment: Record<string, unknown>, name = 'desk.json') {
  const filename = join(dir, name);
  writeFileSync(
    filename,
    JSON.stringify({
      caFile: 'ca.pem',
      certificateFile: 'client.pem',
      keyFile: 'client.key',
      bearerTokenFile: 'token',
      ...enrollment,
    }),
  );
  return filename;
}
