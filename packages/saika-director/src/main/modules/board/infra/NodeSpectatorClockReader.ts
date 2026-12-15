// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';

import type { SpectatorClockReading } from '@/shared/ipc/contracts/board.contract';

/** The fields of a saika-node solo profile (`node.json`) that locate its spectator clock. */
const NodeProfileSchema = z.object({
  profile: z.literal('solo'),
  database: z.string().min(1),
  workspaceId: z.string().uuid(),
  meetId: z.string().uuid(),
  nodeId: z.string().uuid(),
  spectatorClock: z.object({ runId: z.string().uuid() }),
});

/** A row of the `spectator_clock_reading` view in the solo Node's ledger. */
const SpectatorClockRowSchema = z.object({
  runId: z.string().uuid(),
  workspaceId: z.string().uuid(),
  meetId: z.string().uuid(),
  ownerNodeId: z.string().uuid(),
  durationSeconds: z.number().int().positive(),
  startedAt: z.string().datetime().nullable(),
  finishedAt: z.string().datetime().nullable(),
});

/**
 * Reads the spectator clock a saika-node solo profile registered. The profile and the view are Node's
 * formats; each reading opens the ledger read-only and closes it again.
 */
export class NodeSpectatorClockReader {
  private constructor(
    private readonly profile: z.infer<typeof NodeProfileSchema>,
    private readonly databaseFile: string,
  ) {}

  /** Parses the profile file; the ledger path is relative to it. */
  static open(profileFile: string): NodeSpectatorClockReader {
    const profile = NodeProfileSchema.parse(JSON.parse(readFileSync(profileFile, 'utf8')));
    return new NodeSpectatorClockReader(profile, resolve(dirname(profileFile), profile.database));
  }

  get runId(): string {
    return this.profile.spectatorClock.runId;
  }

  read(): SpectatorClockReading {
    const db = new Database(this.databaseFile, { readonly: true, fileMustExist: true, timeout: 250 });
    try {
      db.pragma('trusted_schema = OFF');
      return SpectatorClockRowSchema.parse(
        db
          .prepare(
            'SELECT * FROM spectator_clock_reading WHERE runId=? AND workspaceId=? AND meetId=? AND ownerNodeId=?',
          )
          .get(this.runId, this.profile.workspaceId, this.profile.meetId, this.profile.nodeId),
      );
    } finally {
      db.close();
    }
  }
}
