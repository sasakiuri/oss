// SPDX-License-Identifier: MIT
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { BookStatusView } from './book-status-view.mjs';
import { readBookStatusEdition } from './publication-source.mjs';
import { validateRecord } from './wire.mjs';

const page = new URL('../deploy/book-status.html', import.meta.url);
const script = new URL('./book-status-reader.mjs', import.meta.url);
const maxQueueBytes = 2 * 1024 * 1024;
const maxDeltas = 256;
const interval = 5000;

function readAudience(file) {
  const list = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(list) || !list.every((s) => typeof s === 'string' && /^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i.test(s)))
    throw new Error('Expected an array of viewer certificate SHA-256 fingerprints.');
  return [...new Set(list.map((item) => item.toUpperCase()))].sort();
}

export function startBookStatusDisplay(configFile) {
  const conf = JSON.parse(readFileSync(configFile, 'utf8'));
  const local = (p) => resolve(dirname(resolve(configFile)), p);
  const source = conf.directorPublicationSource;
  validateRecord('Id', source.meetId);
  if (!source.fileIdentity) throw new Error('Register the Director publication source before starting the display.');
  const registered = { ...source, database: local(source.database) };
  const view = new BookStatusView(conf.publicationId);
  const accessFile = local(conf.viewerFingerprints);
  let allowed = readAudience(accessFile);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 2048, perMessageDeflate: false });
  const html = readFileSync(page, 'utf8').replaceAll('BOOK_PUBLICATION_ID', view.id);
  const js = readFileSync(script);
  function refreshAccess() {
    let next;
    try {
      next = readAudience(accessFile);
    } catch {
      next = [];
    }
    if (next.join() !== allowed.join()) {
      allowed = next;
      view.newGeneration();
      for (const socket of sockets.clients) {
        if (socket.readyState !== socket.OPEN) continue;
        socket.send(JSON.stringify(view.reset('ACL_CHANGED')));
        socket.close(1008, 'Access changed');
      }
    }
  }
  function authorized(req) {
    refreshAccess();
    return req.socket.authorized && allowed.includes(req.socket.getPeerCertificate().fingerprint256);
  }
  const sessions = new Map();
  let lastPoll = -Infinity;
  function send(socket, frame, isDelta = false) {
    const session = sessions.get(socket);
    if (!session || session.closing || socket.readyState !== socket.OPEN) return;
    const data = JSON.stringify(frame);
    const size = Buffer.byteLength(data);
    if (session.bytes + size > maxQueueBytes || (isDelta && session.deltas >= maxDeltas)) {
      session.closing = true;
      socket.send(JSON.stringify(view.reset('CLIENT_TOO_SLOW')));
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
  function refresh() {
    refreshAccess();
    let record = null;
    try {
      record = readBookStatusEdition(registered, view.id);
    } catch {
      /* The last verified edition stays visible as stale. */
    }
    const delta = view.update(record);
    lastPoll = performance.now();
    const beat = view.heartbeat();
    for (const [socket, session] of sessions) {
      if (!session.subscribed) continue;
      if (delta) send(socket, delta, true);
      send(socket, beat);
    }
  }
  refresh();
  const server = createServer(
    {
      ca: readFileSync(local(conf.ca)),
      cert: readFileSync(local(conf.cert)),
      key: readFileSync(local(conf.key)),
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
      if (!authorized(req)) return res.writeHead(403).end();
      if (req.method !== 'GET') return res.writeHead(405, { allow: 'GET' }).end();
      if (req.url === '/') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
      if (req.url === '/book-status-reader.mjs')
        return res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(js);
      if (req.url !== '/api/v3/views/' + view.id + '/snapshot') return res.writeHead(404).end();
      const current = view.snapshot();
      if (!current || performance.now() - lastPoll >= interval * 3)
        return res.writeHead(503, { 'retry-after': '5' }).end();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(current));
    },
  );
  server.on('upgrade', (req, socket, head) => {
    if (
      req.url !== '/subscriptions' ||
      !authorized(req) ||
      (req.headers.origin && req.headers.origin !== 'https://' + req.headers.host)
    )
      return socket.destroy();
    sockets.handleUpgrade(req, socket, head, (ws) => sockets.emit('connection', ws));
  });
  sockets.on('connection', (socket) => {
    const session = { subscribed: false, closing: false, deltas: 0, bytes: 0 };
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
        if (binary) throw new Error();
        request = validateRecord('SubscribeRequest', JSON.parse(bytes.toString()));
      } catch {
        socket.close(1008, 'Invalid subscription');
        return;
      }
      if (session.subscribed || request.viewId !== view.id) {
        socket.close(1008, 'Unexpected subscription');
        return;
      }
      clearTimeout(initial);
      const replay = view.resume(request.generation, request.afterCursor);
      if (!Array.isArray(replay)) {
        send(socket, replay);
        socket.close(1000, 'Fetch a new snapshot');
        return;
      }
      session.subscribed = true;
      for (const delta of replay) send(socket, delta, true);
      if (performance.now() - lastPoll < interval * 3) send(socket, view.heartbeat());
    });
  });
  const timer = setInterval(refresh, interval);
  timer.unref();
  const close = () => {
    clearInterval(timer);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    server.close();
  };
  server.once('error', close);
  server.listen(conf.port ?? 8444, conf.host ?? '127.0.0.1');
  return { server, close };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: book-status-display.mjs CONFIG.json');
    const { server, close } = startBookStatusDisplay(process.argv[2]);
    server.once('error', (error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
    server.once('listening', () => console.log('Book status display listening on port ' + server.address().port));
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
