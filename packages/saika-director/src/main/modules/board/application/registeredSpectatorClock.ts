// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
import { SpectatorClockReadingSchema } from '@/shared/ipc/contracts/board.contract';

const profileSchema = z.object({
  profile: z.literal('solo'),
  database: z.string().min(1),
  workspaceId: z.string().uuid(),
  meetId: z.string().uuid(),
  nodeId: z.string().uuid(),
  spectatorClock: z.object({ runId: z.string().uuid() }),
});

export function registeredSpectatorClock(file: string) {
  const config = profileSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  const database = resolve(dirname(file), config.database);
  const { runId } = config.spectatorClock;
  return {
    runId,
    read() {
      const db = new Database(database, { readonly: true, fileMustExist: true, timeout: 250 });
      try {
        db.pragma('trusted_schema = OFF');
        return SpectatorClockReadingSchema.parse(
          db
            .prepare(
              'SELECT * FROM spectator_clock_reading WHERE runId=? AND workspaceId=? AND meetId=? AND ownerNodeId=?',
            )
            .get(runId, config.workspaceId, config.meetId, config.nodeId),
        );
      } finally {
        db.close();
      }
    },
  };
}
