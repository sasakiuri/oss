// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';

import { VistaIdentitySchema } from '../Vista';

import { decrypt, encrypt, keyFor } from './envelope';
import { IDENTITY_PATH, SECURE_PATH, MAX_BYTES, MAX_IDENTITY_BYTES, TIMEOUT_MS, readBounded } from './transport';

/** Whether a URL names a Vista listener: plain HTTP with a host and port only. */
export function isVistaEndpoint(url: URL): boolean {
  return (
    url.protocol === 'http:' &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (url.pathname === '/' || url.pathname === '')
  );
}

export async function requestVista<T = unknown>(
  endpoint: string,
  secret: string,
  method: string,
  path: string,
  body?: unknown,
  expectedSourceId?: string,
): Promise<T> {
  const url = new URL(endpoint);
  if (!isVistaEndpoint(url)) throw new Error('Use a Vista endpoint in the form http://host:port');
  const deadlineAt = Date.now() + TIMEOUT_MS;
  const key = keyFor(secret);
  // An unauthenticated challenge can only deny service: it is bound into the
  // authenticated request and response before any application operation runs.
  const hello: unknown = JSON.parse(await exchange(new URL(IDENTITY_PATH, url), 'GET', undefined, deadlineAt));
  const peer = VistaIdentitySchema.parse(hello);
  const serverSession = (hello as Record<string, unknown>).serverSession;
  if (typeof serverSession !== 'string' || serverSession.length < 32 || serverSession.length > 128)
    throw new Error('Invalid Vista listener challenge');
  if (expectedSourceId !== undefined && peer.sourceId !== expectedSourceId)
    throw new Error('Vista pairing or identity rejected');
  const requestId = randomUUID();
  const payload = encrypt(key, {
    direction: 'request',
    serverSession,
    requestId,
    timestamp: Date.now(),
    targetId: expectedSourceId ?? peer.sourceId,
    method,
    path,
    body,
  });
  if (Buffer.byteLength(payload) > MAX_BYTES) throw new Error('Vista message exceeds size limit');
  const raw = await exchange(new URL(SECURE_PATH, url), 'POST', payload, deadlineAt);
  const message = decrypt(key, raw);
  if (
    message.direction !== 'response' ||
    message.serverSession !== serverSession ||
    message.sourceId !== peer.sourceId ||
    message.requestId !== requestId ||
    typeof message.sourceId !== 'string' ||
    (expectedSourceId !== undefined && message.sourceId !== expectedSourceId)
  )
    throw new Error('Vista response identity mismatch');
  const result = message.response as { ok?: boolean; value?: T; error?: string } | undefined;
  if (!result?.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'Vista request failed');
  return result.value as T;
}

async function exchange(
  url: URL,
  method: 'GET' | 'POST',
  payload: string | undefined,
  deadlineAt: number,
): Promise<string> {
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) throw new Error('Vista request timed out');
  return await new Promise<string>((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        headers:
          payload === undefined
            ? {}
            : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(
            new Error(
              res.statusCode === 401
                ? 'Vista pairing or identity rejected'
                : `Vista transport failed (${res.statusCode})`,
            ),
          );
          return;
        }
        void readBounded(res, method === 'GET' ? MAX_IDENTITY_BYTES : MAX_BYTES).then(resolve, reject);
      },
    );
    const deadline = setTimeout(() => req.destroy(new Error('Vista request timed out')), remaining);
    req.once('close', () => clearTimeout(deadline));
    req.once('error', reject);
    req.end(payload);
  });
}
