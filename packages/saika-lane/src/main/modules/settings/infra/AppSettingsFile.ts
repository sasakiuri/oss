// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';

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
    return lstatSync(this.path, { throwIfNoEntry: false }) !== undefined;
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
    try {
      if (!this.exists()) return initialize();
      const { bytes, needsPrivateMode } = this.readDocument();
      let raw: string;
      let document: Record<string, unknown>;
      try {
        raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
        if (!isRecord(parsed)) throw new Error('settings.json root must be an object');
        document = parsed;
      } catch {
        const backupPath = this.backup(bytes);
        const recovered = initialize();
        // JSON.parse may quote the private document in its diagnostic.
        tryLog('error', '[AppSettingsStore] Recovered from corrupted settings.json', {
          path: this.path,
          backupPath,
        });
        return recovered;
      }

      if (!raw.trim()) return initialize();
      const settings = normalize(document);
      if (needsPrivateMode || raw !== serialize(settings)) this.write(settings);
      return settings;
    } catch (error) {
      tryLog('error', '[AppSettingsStore] Failed to load settings.json', { path: this.path, error });
      throw ErrorCatalog.createError('STORAGE_DATA_CORRUPTED', { path: this.path }, toError(error));
    }
  }

  write(settings: AppSettingsDto): void {
    // Keep even the temporary copy private, including when replacing older permissive settings.
    try {
      replaceFileSync(this.path, serialize(settings), { mode: 0o600 });
    } catch (error) {
      tryLog('error', '[AppSettingsStore] Failed to write settings.json', {
        path: this.path,
        error,
      });
      throw ErrorCatalog.createError('STORAGE_WRITE_ERROR', { key: this.path }, toError(error));
    }
  }

  private readDocument(): { bytes: Buffer; needsPrivateMode: boolean } {
    const entry = lstatSync(this.path, { bigint: true });
    if (!entry.isFile() || entry.nlink !== 1n) throw new Error('settings.json must be a single regular file');
    const file = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(file, { bigint: true });
      if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== entry.dev || opened.ino !== entry.ino)
        throw new Error('settings.json changed while opening it');
      return {
        bytes: readFileSync(file),
        needsPrivateMode: process.platform !== 'win32' && (opened.mode & 0o077n) !== 0n,
      };
    } finally {
      closeSync(file);
    }
  }

  private backup(bytes: Buffer): string {
    const backupPath = `${this.path}.corrupted-${Date.now()}-${randomUUID()}.json`;
    try {
      writeFileSync(backupPath, bytes, { flag: 'wx', mode: 0o600, flush: true });
      return backupPath;
    } catch (error) {
      tryLog('warn', '[AppSettingsStore] Failed to back up corrupted settings.json', {
        path: this.path,
        backupPath,
        error,
      });
      // Preserve the original settings until a private recovery copy has been written.
      throw error;
    }
  }
}
