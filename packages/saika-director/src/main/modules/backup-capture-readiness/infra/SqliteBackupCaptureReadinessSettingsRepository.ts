import type Database from 'better-sqlite3';

import { z } from 'zod';

import type { BackupCaptureReadinessSettings } from '@/shared/ipc/contracts';

import type { IBackupCaptureReadinessSettingsRepository } from '../application/BackupCaptureReadinessService';

/** The stored form of the settings; parsing fixes the key order of `settings_json`. */
const storedSettingsSchema = z.object({
  competitionId: z.string().uuid(),
  eventId: z.string().uuid().nullable(),
  mode: z.enum(['DISABLED', 'ADVISORY', 'REQUIRED']),
  maximumAgeMilliseconds: z.number().int().min(1000).max(3_600_000),
});
// The settings and their stored form convert both ways; an IPC change that would change the stored form fails here.
const toStored = (settings: BackupCaptureReadinessSettings): z.input<typeof storedSettingsSchema> => settings;
const fromStored = (stored: z.output<typeof storedSettingsSchema>): BackupCaptureReadinessSettings => stored;

export class SqliteBackupCaptureReadinessSettingsRepository implements IBackupCaptureReadinessSettingsRepository {
  constructor(private readonly db: Database.Database) {}
  find(competitionId: string): BackupCaptureReadinessSettings | null {
    const row = this.db
      .prepare('SELECT settings_json FROM backup_capture_readiness_settings WHERE competition_id = ?')
      .get(competitionId) as { settings_json: string } | undefined;
    if (!row) return null;
    const value = fromStored(storedSettingsSchema.parse(JSON.parse(row.settings_json)));
    if (value.competitionId !== competitionId) throw new Error('Backup readiness settings identity does not match');
    return value;
  }
  save(settings: BackupCaptureReadinessSettings): void {
    const validated = storedSettingsSchema.parse(toStored(settings));
    this.db
      .prepare(
        `INSERT INTO backup_capture_readiness_settings (competition_id, settings_json) VALUES (?, ?)
      ON CONFLICT(competition_id) DO UPDATE SET settings_json = excluded.settings_json`,
      )
      .run(validated.competitionId, JSON.stringify(validated));
  }
}
