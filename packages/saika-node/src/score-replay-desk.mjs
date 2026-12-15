// SPDX-License-Identifier: MIT
// @ts-check
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { emitKeypressEvents } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { localLedgerPath } from './ledger-location.mjs';
import { readReplay, replayRequest } from './score-replay.mjs';

function context({ venueId, workspaceId, cell }) {
  const { runId, planDigest, stepId, lifecycleEpoch, cellId, revision } = cell;
  return {
    venueId,
    workspaceId,
    targetId: cellId,
    expectedControlRevision: revision,
    payload: { runId, planDigest, stepId, lifecycleEpoch },
  };
}
function request(selected, operation, payload) {
  const { workspaceId, targetId, expectedControlRevision } = selected;
  return {
    schemaVersion: '3.0',
    workspaceId,
    targetId,
    expectedControlRevision,
    payload,
    operation,
    commandId: randomUUID(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
}

export function createDesk(tabs) {
  if (!tabs.length) throw new Error('Select at least one score replay with an external sheet.');
  let active = 0,
    prepared,
    pending;
  const clear = () => {
    prepared = null;
    pending = null;
  };
  const headings = tabs.map((t) => t.read().venueId);
  function key(action) {
    if (action === 'tab') {
      clear();
      active = (active + 1) % tabs.length;
    }
    if (action === 'escape') clear();
    const tab = tabs[active];
    let current = tab.read();
    const selected = context(current);
    const same = prepared && JSON.stringify(prepared.selected) === JSON.stringify(selected);
    if (!same) clear();
    let notice = '[P] Prepare a score review';
    if (action === 'p') {
      clear();
      const receipt = tab.submit(request(selected, 'PrepareStep', selected.payload));
      if (receipt.saved && !receipt.saved.blockingConditions.length) {
        prepared = { selected, token: receipt.saved.readinessToken };
        notice = '[S] Start simulation';
      } else notice = receipt.code ?? receipt.saved.blockingConditions.map((b) => b.reason).join(', ');
    } else if (action === 's' && prepared) {
      const { selected: fixed, token } = prepared;
      pending = request(fixed, 'AuthorizeStep', { ...fixed.payload, readinessToken: token });
    } else if (action === 'y' && pending) {
      const command = pending;
      clear();
      const receipt = tab.submit(command);
      notice = (receipt.code ?? receipt.saved.action) + '  ' + command.commandId;
      current = tab.read();
    } else if ((action === 's' || action === 'y') && !pending) {
      notice = 'Selection expired. Prepare this tab again.';
    }
    const lines = [
      'SAIKA  /  OFFLINE SCORE REPLAY',
      headings.map((id, i) => (i === active ? '[* ' : '[  ') + id.slice(0, 8) + ']').join('  '),
      'Venue  ' + selected.venueId,
      'Workspace  ' + selected.workspaceId,
      'Cell  ' + selected.targetId,
      'Run  ' + selected.payload.runId,
      'Step  ' + selected.payload.stepId,
      'Plan  ' + selected.payload.planDigest,
      'Epoch  ' + selected.payload.lifecycleEpoch,
      'Revision  ' + current.cell.revision + '   ' + current.cell.state,
      '',
      ...(pending ? ['Confirm score replay  ' + pending.commandId, '[Y] Confirm   [Esc] Cancel'] : [notice]),
      '[Tab] Next venue   [Q] Quit',
    ];
    return lines.join('\n');
  }
  return { key };
}

function run(directories) {
  if (!process.stdin.isTTY) throw new Error('Open the score desk in a terminal.');
  const databases = [];
  function close() {
    for (const db of databases.splice(0)) db.close();
    process.stdin.setRawMode(false);
    process.stdin.pause();
  }
  try {
    const tabs = directories.flatMap((dir) => {
      const session = { dir, bootId: randomUUID() };
      const db = new DatabaseSync(localLedgerPath(join(dir, 'score-replay.sqlite')));
      databases.push(db);
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
      function snapshot() {
        db.exec('BEGIN');
        try {
          return readReplay(db, session);
        } finally {
          db.exec('ROLLBACK');
        }
      }
      return snapshot()
        .cells.filter((cell) => cell.scoreSource)
        .map(({ cellId }) => ({
          read() {
            const { venueId, workspaceId, cells } = snapshot();
            return { venueId, workspaceId, cell: cells.find((c) => c.cellId === cellId) };
          },
          submit(command) {
            return replayRequest(db, Buffer.from(JSON.stringify(command)), session);
          },
        }));
    });
    const desk = createDesk(tabs);
    const draw = (action) => process.stdout.write('\x1b[2J\x1b[H' + desk.key(action) + '\n');
    emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.on('keypress', (_, key) => {
      if (key.name === 'q' || (key.ctrl && key.name === 'c')) return close();
      try {
        draw(key.name);
      } catch (e) {
        close();
        throw e;
      }
    });
    draw('open');
  } catch (error) {
    close();
    throw error;
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) run(process.argv.slice(2));
