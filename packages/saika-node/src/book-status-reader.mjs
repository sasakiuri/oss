// SPDX-License-Identifier: Apache-2.0
// Each certificate is bound to its publication or individual certified result.
// This browser module is served directly. Match the v3 wire definitions without converting counters to Number.
const counter = (value) =>
  typeof value === 'string' && /^(?:0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= 9223372036854775807n;
const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

function timestamp(value) {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d\d-\d\d[Tt ](?:(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d|23:59:60)(?:\.\d+)?Z$/.test(value)
  )
    return false;
  // Date normalizes February 30 into March. Check the calendar date before accepting the confirmation.
  const day = value.slice(0, 10);
  const date = new Date(day);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function publicationState({ bookId, viewId }, revision, data = revision) {
  const state = {
    publicationRevision: revision.publicationRevision,
    currentPublicationStatus: revision.currentPublicationStatus,
    freshness: revision.freshness,
    attempt: data.attempt,
    publicationId: data.publicationId,
    headPublicationId: data.headPublicationId,
  };
  if (
    !counter(state.publicationRevision) ||
    !['CURRENT', 'REVIEW_REQUIRED', 'WITHDRAWN', 'SUPERSEDED'].includes(state.currentPublicationStatus) ||
    !['LIVE', 'STALE'].includes(state.freshness) ||
    state.publicationId !== bookId ||
    (bookId === viewId && state.attempt !== undefined) ||
    (bookId !== viewId &&
      (state.attempt?.attemptId !== viewId ||
        !uuid(state.attempt.cellId) ||
        !uuid(state.attempt.participantId) ||
        !uuid(state.attempt.resultId) ||
        !uuid(state.attempt.eventId) ||
        (state.attempt.totalScore !== null &&
          (!Number.isFinite(state.attempt.totalScore) || state.currentPublicationStatus !== 'CURRENT')))) ||
    (state.headPublicationId !== null && !uuid(state.headPublicationId))
  )
    throw new Error();
  return state;
}

export function readSnapshot(target, message, current = null) {
  if (
    message.schemaVersion !== '3.0' ||
    message.completeness !== 'RECONCILED' ||
    message.viewId !== target.viewId ||
    !uuid(message.generation) ||
    !counter(message.cursor) ||
    !counter(message.resultRevision)
  )
    throw new Error();
  const snapshot = {
    generation: message.generation,
    cursor: message.cursor,
    resultRevision: message.resultRevision,
    ...publicationState(target, message, message.data),
  };
  if (current?.generation === snapshot.generation) {
    if (
      snapshot.resultRevision !== current.resultRevision ||
      BigInt(snapshot.cursor) < BigInt(current.cursor) ||
      (snapshot.cursor === current.cursor &&
        (snapshot.publicationRevision !== current.publicationRevision || snapshot.freshness !== current.freshness))
    )
      throw new Error();
    checkPublicationUpdate(current, snapshot);
  }
  return snapshot;
}

// A confirmed heartbeat returns the unchanged state. Only the connection owns the heartbeat clock.
export function readUpdate(target, current, message) {
  const { bookId, viewId } = target;
  if (message.viewId !== viewId || message.generation !== current.generation) throw new Error();
  if (message.type === 'HEARTBEAT') {
    if (
      message.highWatermark !== current.cursor ||
      !timestamp(message.serverRecordedAt) ||
      Object.keys(message).length !== 5
    )
      throw new Error();
    return current;
  }
  const change = message.changes?.[0];
  if (
    message.type !== undefined ||
    message.schemaVersion !== '3.0' ||
    message.fromCursor !== current.cursor ||
    !counter(message.toCursor) ||
    BigInt(message.toCursor) !== BigInt(current.cursor) + 1n ||
    message.resultRevision !== current.resultRevision ||
    !Array.isArray(message.changes) ||
    message.changes.length !== 1 ||
    change.operation !== 'UPSERT' ||
    change.entityType !== (bookId !== viewId ? 'CERTIFIED_ATTEMPT_RESULT' : 'RESULTS_BOOK_STATUS') ||
    change.entityId !== viewId
  )
    throw new Error();
  const state = publicationState(target, change.data);
  checkPublicationUpdate(current, state);
  return { ...current, cursor: message.toCursor, ...state };
}

function checkPublicationUpdate(current, state) {
  // The assignment is fixed for this edition. A change of status can hide the certified total.
  if (
    current.attempt &&
    (['cellId', 'eventId', 'participantId', 'resultId'].some((key) => state.attempt[key] !== current.attempt[key]) ||
      (state.currentPublicationStatus === 'CURRENT' &&
        current.currentPublicationStatus === 'CURRENT' &&
        state.attempt.totalScore !== current.attempt.totalScore))
  )
    throw new Error();
  if (
    BigInt(state.publicationRevision) < BigInt(current.publicationRevision) ||
    (state.publicationRevision === current.publicationRevision &&
      (state.currentPublicationStatus !== current.currentPublicationStatus ||
        state.headPublicationId !== current.headPublicationId))
  )
    throw new Error();
}

function startReader() {
  const bookId = document.querySelector('main').dataset.book;
  const viewId = document.querySelector('main').dataset.view;
  const target = { bookId, viewId };
  const individual = viewId !== bookId;
  const element = (id) => document.getElementById(id);
  if (individual) {
    document.title = document.querySelector('h1').textContent = 'Individual certified result';
    element('individual').hidden = false;
    element('attempt').textContent = viewId;
  }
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
    if (individual) {
      element('cell').textContent = current?.attempt?.cellId ?? '—';
      element('participant').textContent = current?.attempt?.participantId ?? '—';
      element('result').textContent = current?.attempt?.resultId ?? '—';
      element('total').textContent = current?.attempt?.totalScore ?? '—';
    }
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
          const response = await fetch('/api/v3/views/' + viewId + '/snapshot', {
            cache: 'no-store',
            signal: AbortSignal.timeout(5000),
          });
          if (attempt !== connection) return;
          if ([403, 404].includes(response.status)) current = null;
          if (!response.ok) throw new Error();
          const initial = readSnapshot(target, await response.json(), current);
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
              viewId,
              generation: current.generation,
              afterCursor: current.cursor,
            }),
          );
        };
        ws.onmessage = ({ data }) => {
          if (attempt !== connection) return;
          const receivedAt = performance.now();
          try {
            if (typeof data !== 'string') throw new Error();
            const frame = JSON.parse(data);
            if (frame.type === 'RESET_REQUIRED' && frame.viewId === viewId) {
              retry(100, true, 'Refreshing the publication register…');
              return;
            }
            queuedBytes += new Blob([data]).size;
            if (!frame.type) deltas++;
            if (queuedBytes > 2 * 1024 * 1024 || deltas > 256) {
              retry(100, true, 'Refreshing the publication register…');
              return;
            }
            pending.push({ frame, receivedAt });
            if (drawPending) return;
            drawPending = true;
            requestAnimationFrame(() => {
              if (attempt !== connection) return;
              try {
                for (const item of pending) {
                  current = readUpdate(target, current, item.frame);
                  if (item.frame.type === 'HEARTBEAT') {
                    caughtUp = true;
                    lastHeartbeat = item.receivedAt;
                  }
                }
                // A background tab may resume drawing before its overdue timer runs.
                if (!expireConnection()) draw();
              } catch {
                // Resuming from the same cursor would request the unusable delta again.
                retry(100, false, 'Revision missing · rechecking the publication register', true);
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

  function expireConnection() {
    if (!socket || performance.now() - lastHeartbeat < 15000) return false;
    retry(1000, false, 'No recent confirmation · last known status');
    return true;
  }
  setInterval(expireConnection, 500);
  retry(0, true, 'Checking the publication register…');
}

if (typeof document !== 'undefined') startReader();
