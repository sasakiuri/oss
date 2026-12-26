// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { replaceFileSync } from '@sasakiuri/saika-platform/files';

import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { toError } from '@/main/shared-infra/errors/toError';
import { getLogger } from '@/main/shared-infra/logging';
import type { AppSettingsDto } from '@/shared/ipc/contracts';

import { isRecord } from '../application/SettingsDocument';

function serialize(settings: AppSettingsDto): string {
  return `${JSON.stringify(settings, null, 2)}\n`;
}

function tryLog(level: 'warn' | 'error', message: string, metadata: Record<string, unknown>): void {
  try {
    getLogger()[level](message, 'module', metadata);
  } catch {
    // Logger may not be initialized yet during early startup and unit tests.
  }
}

/** Reads and replaces settings.json and preserves corrupted input for diagnosis. */
export class AppSettingsFile {
  constructor(readonly path: string) {}

  exists(): boolean {
    return existsSync(this.path);
  }

  read(
    initial: () => AppSettingsDto,
    normalize: (document: Record<string, unknown>) => AppSettingsDto,
  ): AppSettingsDto {
    const initialize = () => {
      const settings = initial();
      this.write(settings);
      return settings;
    };
    if (!this.exists()) return initialize();

    try {
      const raw = readFileSync(this.path, 'utf8');
      if (!raw.trim()) return initialize();

      let document: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!isRecord(parsed)) throw new Error('settings.json root must be an object');
        document = parsed;
      } catch (error) {
        const backupPath = this.backup(raw);
        const recovered = initialize();
        tryLog('error', '[AppSettingsStore] Recovered from corrupted settings.json', {
          path: this.path,
          backupPath,
          error,
        });
        return recovered;
      }

      const settings = normalize(document);
      if (raw !== serialize(settings)) this.write(settings);
      return settings;
    } catch (error) {
      tryLog('error', '[AppSettingsStore] Failed to load settings.json', { path: this.path, error });
      throw ErrorCatalog.createError('STORAGE_DATA_CORRUPTED', { path: this.path }, toError(error));
    }
  }

  write(settings: AppSettingsDto): void {
    // Replace the file in one rename so a crash mid-write leaves the previous document intact. The new file keeps
    // the permissions of the one it replaces.
    try {
      replaceFileSync(this.path, serialize(settings));
    } catch (error) {
      tryLog('error', '[AppSettingsStore] Failed to write settings.json', {
        path: this.path,
        error,
      });
      throw ErrorCatalog.createError('STORAGE_WRITE_ERROR', { key: this.path }, toError(error));
    }
  }

  private backup(raw: string): string | null {
    const backupPath = `${this.path}.corrupted-${Date.now()}.json`;
    try {
      mkdirSync(dirname(backupPath), { recursive: true });
      writeFileSync(backupPath, raw, 'utf8');
      return backupPath;
    } catch (error) {
      tryLog('warn', '[AppSettingsStore] Failed to back up corrupted settings.json', {
        path: this.path,
        backupPath,
        error,
      });
      return null;
    }
  }
}
