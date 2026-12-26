// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';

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
      return this.schema.parse(JSON.parse(await readFile(this.path, 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new Error('Saved Vista data is invalid or unsupported. The file was not changed.', { cause: error });
      const value = this.schema.parse(create());
      const result = await this.write(value);
      if (!result.durable) throw result.error;
      return value;
    }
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
