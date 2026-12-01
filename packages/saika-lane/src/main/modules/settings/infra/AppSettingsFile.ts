// SPDX-License-Identifier: MIT
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { getLogger } from '@/main/shared-infra/logging';
import { ErrorCatalog } from '@/shared/errors/ErrorCatalog';
import { toError } from '@/shared/errors/toError';
import type { AppSettingsDto } from '@/shared/ipc/contracts';

import { isRecord } from '../application/SettingsDocument';

/** Pauses between rename attempts while Windows holds the new file (antivirus, indexer); 150 ms in total. */
const RENAME_RETRY_DELAYS_MS = [10, 20, 40, 80] as const;
const TRANSIENT_RENAME_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);

function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

/** Renames over `target`, retrying briefly on Windows when another process still holds the source. */
function replaceFile(source: string, target: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(source, target);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      if (process.platform !== 'win32' || delay === undefined || !code || !TRANSIENT_RENAME_ERRORS.has(code)) {
        throw error;
      }
      sleepSync(delay);
    }
  }
}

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
    // Replace the file in one rename so a crash mid-write leaves the previous document intact.
    const temporaryPath = `${this.path}.tmp`;
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      const existingMode = statSync(this.path, { throwIfNoEntry: false })?.mode;
      writeFileSync(temporaryPath, serialize(settings), { encoding: 'utf8', flush: true });
      // The rename replaces the file, so carry over the permissions of the one it replaces.
      if (existingMode !== undefined) chmodSync(temporaryPath, existingMode & 0o7777);
      replaceFile(temporaryPath, this.path);
    } catch (error) {
      try {
        rmSync(temporaryPath, { force: true });
      } catch {
        // Report the write failure; a leftover temporary file is replaced by the next write.
      }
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
