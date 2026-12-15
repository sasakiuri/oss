// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { boardModule } from '@/main/modules/board/board.module';
import { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { boardContract } from '@/shared/ipc/contracts';
import type { InferHandlers } from '@sasakiuri/saika-ipc';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
const MEET_ID = '33333333-3333-4333-8333-333333333333';
const NODE_ID = '44444444-4444-4444-8444-444444444444';

// The registration tables and the reading view a saika-node solo profile keeps.
const NODE_SPECTATOR_CLOCK_SCHEMA = `
  CREATE TABLE spectator_clock_registration (
    single INTEGER PRIMARY KEY CHECK(single=1), workspace TEXT NOT NULL, meet TEXT NOT NULL, owner TEXT NOT NULL,
    run TEXT NOT NULL, duration INTEGER NOT NULL, observer TEXT NOT NULL, official TEXT NOT NULL
  ) STRICT;
  CREATE TABLE spectator_clock_reports (
    kind TEXT PRIMARY KEY CHECK(kind IN ('OBSERVED_START','CONFIRMED_FINISH')), instant TEXT NOT NULL,
    digest TEXT UNIQUE NOT NULL, original BLOB NOT NULL
  ) STRICT;
  CREATE VIEW spectator_clock_reading AS SELECT r.run AS runId,r.workspace AS workspaceId,
    r.meet AS meetId,r.owner AS ownerNodeId,r.duration AS durationSeconds,o.instant AS startedAt,f.instant AS finishedAt
    FROM spectator_clock_registration r LEFT JOIN spectator_clock_reports o ON o.kind='OBSERVED_START'
    LEFT JOIN spectator_clock_reports f ON f.kind='CONFIRMED_FINISH' WHERE r.single=1;`;

let directory: string;
let argv: string[];

function writeNodeProfile(profile: Record<string, unknown> = {}, owner = NODE_ID): string {
  const db = new Database(join(directory, 'solo.sqlite'));
  db.exec(NODE_SPECTATOR_CLOCK_SCHEMA);
  db.prepare('INSERT INTO spectator_clock_registration VALUES (1, ?, ?, ?, ?, 600, ?, ?)').run(
    WORKSPACE_ID,
    MEET_ID,
    owner,
    RUN_ID,
    'observer',
    'official',
  );
  db.prepare('INSERT INTO spectator_clock_reports VALUES (?, ?, ?, ?)').run(
    'OBSERVED_START',
    '2026-09-10T00:00:00.000Z',
    'digest',
    Buffer.from('{}'),
  );
  db.close();
  const file = join(directory, 'node.json');
  writeFileSync(
    file,
    JSON.stringify({
      profile: 'solo',
      database: 'solo.sqlite',
      workspaceId: WORKSPACE_ID,
      meetId: MEET_ID,
      nodeId: NODE_ID,
      spectatorClock: { runId: RUN_ID },
      ...profile,
    }),
  );
  return file;
}

function registerBoard() {
  const windowManager = { createBoardWindow: vi.fn(async () => 'board-window') };
  let handlers!: InferHandlers<typeof boardContract>;
  boardModule.register({
    queryBus: new QueryBus(),
    windowManager: windowManager as never,
    ipcRouter: {
      register: vi.fn((_contract, registeredHandlers) => {
        handlers = registeredHandlers;
      }),
    } as never,
  });
  return { handlers, windowManager };
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'saika-spectator-clock-'));
  argv = [...process.argv];
});

afterEach(() => {
  process.argv.splice(0, process.argv.length, ...argv);
  rmSync(directory, { recursive: true, force: true });
});

describe('Node spectator clock', () => {
  it('reads the registered run from the Node profile once the ranking board opens', async () => {
    process.argv.push(`--spectator-clock=${writeNodeProfile()}`);
    const { handlers, windowManager } = registerBoard();

    expect(() => handlers.getSpectatorClock()).toThrow(new Error('No Node spectator clock is configured.'));
    await handlers.openRankingBoard();

    expect(windowManager.createBoardWindow).toHaveBeenCalledWith({ type: 'ranking-board', spectatorRunId: RUN_ID });
    await expect(handlers.getSpectatorClock()).resolves.toEqual({
      runId: RUN_ID,
      workspaceId: WORKSPACE_ID,
      meetId: MEET_ID,
      ownerNodeId: NODE_ID,
      durationSeconds: 600,
      startedAt: '2026-09-10T00:00:00.000Z',
      finishedAt: null,
    });
  });

  it('opens the ranking board without a clock when no profile is named', async () => {
    const { handlers, windowManager } = registerBoard();

    await handlers.openRankingBoard();

    expect(windowManager.createBoardWindow).toHaveBeenCalledWith({ type: 'ranking-board' });
    expect(() => handlers.getSpectatorClock()).toThrow(new Error('No Node spectator clock is configured.'));
  });

  it('refuses a profile that is not a solo Node profile and a run another Node owns', async () => {
    process.argv.push(`--spectator-clock=${writeNodeProfile({ profile: 'office' })}`);
    await expect(registerBoard().handlers.openRankingBoard()).rejects.toThrow();

    rmSync(join(directory, 'solo.sqlite'));
    process.argv.splice(0, process.argv.length, ...argv, `--spectator-clock=${writeNodeProfile({}, RUN_ID)}`);
    const { handlers } = registerBoard();
    await handlers.openRankingBoard();
    expect(() => handlers.getSpectatorClock()).toThrow();
  });
});
