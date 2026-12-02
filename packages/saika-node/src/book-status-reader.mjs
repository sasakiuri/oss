// SPDX-License-Identifier: MIT
// This recipient reads only the certified booklet's public edition, status and successor ID.
const bookId = document.querySelector('main').dataset.book;
const element = (id) => document.getElementById(id);
const counter = (value) => typeof value === 'string' && /^(?:0|[1-9][0-9]{0,18})$/.test(value);
const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
let current = null;
let socket = null;
let reconnect;
let connection = 0;
let lastHeartbeat = -Infinity;
let caughtUp = false;

function draw(message) {
  const verified = caughtUp && current?.freshness === 'LIVE';
  element('connection').textContent =
    message ?? (verified ? 'Publication register confirmed' : 'Last known status · awaiting confirmation');
  element('edition').textContent = current?.resultRevision ?? '—';
  element('publication').textContent = current
    ? current.currentPublicationStatus + (verified ? '' : ' (last known)')
    : '—';
  element('head').textContent = current ? (current.headPublicationId ?? 'No current edition') : '—';
  element('revision').textContent = current?.publicationRevision ?? '—';
}

function checkState(state) {
  if (
    !counter(state.publicationRevision) ||
    !['CURRENT', 'WITHDRAWN', 'SUPERSEDED'].includes(state.currentPublicationStatus) ||
    !['LIVE', 'STALE'].includes(state.freshness) ||
    state.publicationId !== bookId ||
    (state.headPublicationId !== null && !uuid(state.headPublicationId))
  )
    throw new Error();
}

function snapshot(message) {
  if (
    message.schemaVersion !== '3.0' ||
    message.viewId !== bookId ||
    !uuid(message.generation) ||
    !counter(message.cursor) ||
    !counter(message.resultRevision)
  )
    throw new Error();
  const state = {
    generation: message.generation,
    cursor: message.cursor,
    resultRevision: message.resultRevision,
    publicationRevision: message.publicationRevision,
    currentPublicationStatus: message.currentPublicationStatus,
    freshness: message.freshness,
    publicationId: message.data.publicationId,
    headPublicationId: message.data.headPublicationId,
  };
  checkState(state);
  return state;
}

function apply(message) {
  if (message.viewId !== bookId || message.generation !== current.generation) throw new Error();
  if (message.type === 'HEARTBEAT') {
    if (message.highWatermark !== current.cursor) throw new Error();
    caughtUp = true;
    lastHeartbeat = performance.now();
    return;
  }
  const change = message.changes?.[0];
  if (
    message.schemaVersion !== '3.0' ||
    message.fromCursor !== current.cursor ||
    !counter(message.toCursor) ||
    BigInt(message.toCursor) !== BigInt(current.cursor) + 1n ||
    message.resultRevision !== current.resultRevision ||
    message.changes.length !== 1 ||
    change.operation !== 'UPSERT' ||
    change.entityType !== 'RESULTS_BOOK_STATUS' ||
    change.entityId !== bookId
  )
    throw new Error();
  const state = change.data;
  checkState(state);
  if (
    BigInt(state.publicationRevision) < BigInt(current.publicationRevision) ||
    (state.publicationRevision === current.publicationRevision &&
      (state.currentPublicationStatus !== current.currentPublicationStatus ||
        state.headPublicationId !== current.headPublicationId))
  )
    throw new Error();
  current = {
    ...current,
    cursor: message.toCursor,
    publicationRevision: state.publicationRevision,
    currentPublicationStatus: state.currentPublicationStatus,
    headPublicationId: state.headPublicationId,
    freshness: state.freshness,
  };
}

function retry(delay, reset = false, message, checkAccess = false) {
  const attempt = ++connection;
  clearTimeout(reconnect);
  caughtUp = false;
  if (reset) current = null;
  socket?.close();
  socket = null;
  draw(message);
  reconnect = setTimeout(async () => {
    if (attempt !== connection) return;
    try {
      if (!current || checkAccess) {
        const response = await fetch('/api/v3/views/' + bookId + '/snapshot', {
          cache: 'no-store',
          signal: AbortSignal.timeout(5000),
        });
        if (attempt !== connection) return;
        if (response.status === 403) current = null;
        if (!response.ok) throw new Error();
        const initial = snapshot(await response.json());
        if (attempt !== connection) return;
        current = initial;
        draw('Checking for later revisions…');
      }
      const ws = new WebSocket('wss://' + location.host + '/subscriptions');
      socket = ws;
      lastHeartbeat = performance.now();
      let opened = false;
      let pending = [],
        queuedBytes = 0,
        deltas = 0,
        drawPending = false;
      ws.onopen = () => {
        if (attempt !== connection) return;
        opened = true;
        ws.send(
          JSON.stringify({
            type: 'SUBSCRIBE',
            viewId: bookId,
            generation: current.generation,
            afterCursor: current.cursor,
          }),
        );
      };
      ws.onmessage = ({ data }) => {
        if (attempt !== connection) return;
        try {
          if (typeof data !== 'string') throw new Error();
          const frame = JSON.parse(data);
          if (frame.type === 'RESET_REQUIRED' && frame.viewId === bookId) {
            retry(100, true, 'Refreshing the publication register…');
            return;
          }
          queuedBytes += new Blob([data]).size;
          if (!frame.type) deltas++;
          if (queuedBytes > 2 * 1024 * 1024 || deltas > 256) {
            retry(100, true, 'Refreshing the publication register…');
            return;
          }
          pending.push(frame);
          if (drawPending) return;
          drawPending = true;
          requestAnimationFrame(() => {
            if (attempt !== connection) return;
            try {
              for (const item of pending) apply(item);
              draw();
            } catch {
              retry(100, false, 'Revision missing · rechecking the publication register');
            }
            pending = [];
            queuedBytes = 0;
            deltas = 0;
            drawPending = false;
          });
        } catch {
          retry(500, true, 'Refreshing the publication register…');
        }
      };
      ws.onclose = ({ code }) => {
        if (attempt === connection) retry(1000, code === 1008, undefined, !opened);
      };
      ws.onerror = () => {
        if (attempt === connection) ws.close();
      };
    } catch {
      if (attempt === connection) retry(1000, false, 'Publication register unavailable', true);
    }
  }, delay);
}

setInterval(() => {
  if (socket && performance.now() - lastHeartbeat >= 15000)
    retry(1000, false, 'No recent confirmation · last known status');
}, 500);
retry(0, true, 'Checking the publication register…');
