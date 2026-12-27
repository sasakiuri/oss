// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { dirname, resolve } from 'node:path';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { WebSocketServer } from 'ws';

import { readAccessJson } from './app/access-json.mjs';
import { runCli } from './app/cli.mjs';
import { requireListenerAddress, requireListenerRuntime } from './app/office-runtime.mjs';
import { BookStatusView } from './client/book-status-view.mjs';
import { publicationChecks } from './client/publication-checks.mjs';
import { readKeyMaterial } from './ledger/local-file.mjs';
import { readBookStatusEdition, readCertifiedAttemptRegister } from './records/results/director-publication-source.mjs';
import { validateRecord } from './wire.mjs';

const page = new URL('../deploy/book-status.html', import.meta.url);
const script = new URL('./book-status-reader.mjs', import.meta.url);
const maxQueueBytes = 2 * 1024 * 1024;
const maxDeltas = 256;
const maxSubscriptionBytes = 2048;
const interval = 5000;

function readAudience(file, publicationId, attempts) {
  const list = readAccessJson(file);
  if (!Array.isArray(list)) throw new Error('Expected a viewer access list.');
  const access = new Map();
  for (const item of list) {
    const shared = typeof item === 'string';
    const fingerprint = shared ? item : item?.fingerprint256;
    const viewId = shared ? publicationId : item?.attemptId;
    if (
      typeof fingerprint !== 'string' ||
      !/^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i.test(fingerprint) ||
      (!shared && (item.role !== 'athlete-display' || !attempts.has(viewId)))
    )
      throw new Error('Invalid viewer certificate or certified attempt assignment.');
    const key = fingerprint.toUpperCase();
    if (access.has(key) && access.get(key) !== viewId) throw new Error('Ambiguous viewer assignment.');
    access.set(key, viewId);
  }
  return access;
}

export function startBookStatusDisplay(configFile) {
  const conf = readAccessJson(configFile);
  const host = conf.host ?? '127.0.0.1';
  const port = conf.port ?? 8444;
  requireListenerAddress(host, port);
  requireListenerRuntime(process.versions.node, host);
  const local = (p) => resolve(dirname(resolve(configFile)), p);
  const view = new BookStatusView(conf.publicationId);
  const source = conf.directorPublicationSource;
  if (Boolean(source) === Boolean(conf.publicationReader))
    throw new Error('Configure one publication source: a Director register or a Node reader enrollment.');
  let registered, checks;
  if (source) {
    validateRecord('Id', source.meetId);
    if (!source.fileIdentity) throw new Error('Register the Director publication source before starting the display.');
    registered = { ...source, database: local(source.database) };
  } else {
    checks = publicationChecks({ reader: local(conf.publicationReader), publication: view.id, includeEdition: true });
  }
  if (conf.certifiedAttemptRegister && !registered)
    throw new Error('Individual result views require their filed Director register.');
  const attempts = conf.certifiedAttemptRegister
    ? readCertifiedAttemptRegister(registered, view.id, conf.certifiedAttemptRegister)
    : new Map();
  const views = new Map([[view.id, view]]);
  for (const [id, attempt] of attempts) views.set(id, new BookStatusView(view.id, undefined, attempt));
  const accessFile = local(conf.viewerFingerprints);
  let allowed = readAudience(accessFile, view.id, attempts);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: maxSubscriptionBytes, perMessageDeflate: false });
  const html = readFileSync(page, 'utf8').replaceAll('BOOK_PUBLICATION_ID', view.id);
  const js = readFileSync(script);
  function refreshAccess() {
    let next;
    try {
      next = readAudience(accessFile, view.id, attempts);
    } catch {
      next = new Map();
    }
    if (next.size !== allowed.size || [...next].some(([key, id]) => allowed.get(key) !== id)) {
      allowed = next;
      for (const stream of views.values()) stream.newGeneration();
      for (const socket of sockets.clients) {
        if (socket.readyState !== socket.OPEN) continue;
        socket.send(JSON.stringify(sessions.get(socket).view.reset('ACL_CHANGED')));
        socket.close(1008, 'Access changed');
      }
    }
  }
  function authorized(req) {
    refreshAccess();
    return req.socket.authorized && views.get(allowed.get(req.socket.getPeerCertificate().fingerprint256));
  }
  /**
   * @typedef {import('ws').WebSocket} ViewerSocket
   * @typedef {{view:BookStatusView,subscribed:boolean,closing:boolean,deltas:number,bytes:number}} Session
   */
  /** @type {Map<ViewerSocket,Session>} */
  const sessions = new Map();
  let lastPoll = -Infinity;
  /** @param {ViewerSocket} socket */
  function send(socket, frame, isDelta = false) {
    const session = sessions.get(socket);
    if (!session || session.closing || socket.readyState !== socket.OPEN) return;
    const data = JSON.stringify(frame);
    const size = Buffer.byteLength(data);
    if (session.bytes + size > maxQueueBytes || (isDelta && session.deltas >= maxDeltas)) {
      session.closing = true;
      socket.send(JSON.stringify(session.view.reset('CLIENT_TOO_SLOW')));
      socket.close(1013, 'Fetch a new snapshot');
      return;
    }
    session.bytes += size;
    if (isDelta) session.deltas++;
    socket.send(data, (error) => {
      session.bytes -= size;
      if (isDelta) session.deltas--;
      if (error) socket.terminate();
    });
  }
  let polling = false;
  let closed = false;
  async function refresh() {
    refreshAccess();
    if (closed || polling) return;
    polling = true;
    let record = null;
    try {
      if (checks) {
        const { value } = await checks.next();
        if (value?.verification === 'CONFIRMED') {
          const { currentStatus, statusRevision, headPublicationId } = value.status;
          record = { edition: value.edition, currentStatus, statusRevision, headPublicationId };
        }
      } else {
        record = readBookStatusEdition(registered, view.id);
      }
    } catch {
      /* The last verified edition stays visible as stale. */
    } finally {
      polling = false;
    }
    if (closed) return;
    // A remote register lookup can outlive a viewer's authorization.
    if (checks) refreshAccess();
    lastPoll = performance.now();
    const changes = new Map();
    for (const stream of views.values()) changes.set(stream, stream.update(record));
    for (const [socket, session] of sessions) {
      if (!session.subscribed) continue;
      const delta = changes.get(session.view);
      if (delta) send(socket, delta, true);
      send(socket, session.view.heartbeat());
    }
  }
  refresh();
  const server = createServer(
    {
      ca: readKeyMaterial(local(conf.ca)),
      cert: readKeyMaterial(local(conf.cert)),
      key: readKeyMaterial(local(conf.key)),
      minVersion: 'TLSv1.2',
      requestCert: true,
      rejectUnauthorized: true,
    },
    (req, res) => {
      res.setHeader('cache-control', 'no-store');
      res.setHeader('x-content-type-options', 'nosniff');
      res.setHeader(
        'content-security-policy',
        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      );
      const stream = authorized(req);
      if (!stream) return res.writeHead(403).end();
      if (req.method !== 'GET') return res.writeHead(405, { allow: 'GET' }).end();
      if (req.url === '/')
        return res
          .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          .end(html.replace('BOOK_VIEW_ID', stream.id));
      if (req.url === '/book-status-reader.mjs')
        return res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(js);
      if (req.url !== '/api/v3/views/' + stream.id + '/snapshot') return res.writeHead(404).end();
      const current = stream.snapshot();
      if (!current || performance.now() - lastPoll >= interval * 3)
        return res.writeHead(503, { 'retry-after': '5' }).end();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(current));
    },
  );
  server.on('upgrade', (req, socket, head) => {
    const stream = authorized(req);
    if (
      req.url !== '/subscriptions' ||
      !stream ||
      (req.headers.origin && req.headers.origin !== 'https://' + req.headers.host)
    )
      return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => subscribe(ws, stream));
  });
  /**
   * @param {ViewerSocket} socket
   * @param {BookStatusView} stream The view assigned to this viewer when the connection was accepted.
   */
  function subscribe(socket, stream) {
    const session = { view: stream, subscribed: false, closing: false, deltas: 0, bytes: 0 };
    sessions.set(socket, session);
    const initial = setTimeout(() => socket.close(1008, 'Subscription required'), interval * 3);
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      sessions.delete(socket);
      clearTimeout(initial);
    });
    socket.on('message', (bytes, binary) => {
      let request;
      try {
        if (binary || !Buffer.isBuffer(bytes)) throw new Error();
        request = validateRecord('SubscribeRequest', parseWireJson(bytes, maxSubscriptionBytes));
      } catch {
        socket.close(1008, 'Invalid subscription');
        return;
      }
      if (session.subscribed || request.viewId !== stream.id) {
        socket.close(1008, 'Unexpected subscription');
        return;
      }
      // The access file may have changed since the TLS upgrade. A change closes all old sessions.
      refreshAccess();
      if (socket.readyState !== socket.OPEN) return;
      clearTimeout(initial);
      const replay = stream.resume(request.generation, request.afterCursor);
      if (!Array.isArray(replay)) {
        send(socket, replay);
        socket.close(1000, 'Fetch a new snapshot');
        return;
      }
      session.subscribed = true;
      for (const delta of replay) send(socket, delta, true);
      if (performance.now() - lastPoll < interval * 3) send(socket, stream.heartbeat());
    });
  }
  const timer = setInterval(refresh, interval);
  timer.unref();
  const close = () => {
    closed = true;
    void checks?.return();
    clearInterval(timer);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  };
  server.once('error', close);
  server.listen(port, host);
  return { server, close };
}

runCli(import.meta.main, async () => {
  if (process.argv.length !== 3) throw new Error('Usage: book-status-display.mjs CONFIG.json');
  const { server, close } = startBookStatusDisplay(process.argv[2]);
  server.once('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.once('listening', () =>
    console.log(
      'Book status display listening on port ' + /** @type {import('node:net').AddressInfo} */ (server.address()).port,
    ),
  );
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
});
