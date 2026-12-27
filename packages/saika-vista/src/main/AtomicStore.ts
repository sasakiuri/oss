// SPDX-License-Identifier: Apache-2.0
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';

import { replaceFile } from '@sasakiuri/saika-platform/files';
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import type { z } from 'zod';

/** The file was replaced, but the following storage confirmation failed. */
export class AtomicStoreSyncError extends Error {
  constructor(cause: unknown) {
    super(
      `Vista data was replaced, but durable storage was not confirmed: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

export type StoreWriteResult = { durable: true } | { durable: false; error: AtomicStoreSyncError };

/** Failures before rename preserve the previous file; later failures report that replacement occurred. */
export class AtomicStore<T> {
  private readonly writes = new SerialQueue();

  constructor(
    private readonly path: string,
    private readonly schema: z.ZodType<T>,
  ) {}

  async read(create: () => T): Promise<T> {
    try {
      const entry = await lstat(this.path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (entry) {
        if (!entry.isFile() || entry.nlink !== 1n) throw new Error('Invalid display state file');
        const file = await open(
          this.path,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        );
        try {
          const opened = await file.stat({ bigint: true });
          if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== entry.dev || opened.ino !== entry.ino)
            throw new Error('Display state changed while opening it');
          const raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.readFile());
          const value = this.schema.parse(JSON.parse(raw));
          if (process.platform !== 'win32' && (opened.mode & 0o077n) !== 0n) await file.chmod(0o600);
          return value;
        } finally {
          await file.close();
        }
      }
    } catch {
      // A parser's diagnostic can include pairing credentials from the saved document.
      throw new Error('Saved Vista data is invalid or unsupported. The file was not changed.');
    }
    const value = this.schema.parse(create());
    const result = await this.write(value);
    if (!result.durable) throw result.error;
    return value;
  }

  write(value: T): Promise<StoreWriteResult> {
    const content = JSON.stringify(this.schema.parse(value));
    return this.writes.run(() => this.replace(content));
  }

  private async replace(content: string): Promise<StoreWriteResult> {
    const result = await replaceFile(this.path, content, { mode: 0o600 });
    return result.durable ? result : { durable: false, error: new AtomicStoreSyncError(result.error) };
  }
}
