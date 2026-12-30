// SPDX-License-Identifier: Apache-2.0
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { DocumentRecord } from '../../src/entities/document/model';

export const documentCatalogPath = '.generated/documents.json';

export async function readDocumentCatalog(): Promise<DocumentRecord[]> {
  return JSON.parse(await readFile(documentCatalogPath, 'utf8')) as DocumentRecord[];
}

/** The scanner replaces a record on edit. Keep its JSON only while that record is still in use. */
export function createCatalogWriter(output: string) {
  const encoded = new WeakMap<DocumentRecord, Buffer>();
  const comma = Buffer.from(',');
  return async (records: readonly DocumentRecord[]) => {
    const parts: Buffer[] = [Buffer.from('[')];
    for (const record of records) {
      let bytes = encoded.get(record);
      if (!bytes) {
        bytes = Buffer.from(JSON.stringify(record));
        encoded.set(record, bytes);
      }
      if (parts.length > 1) parts.push(comma);
      parts.push(bytes);
    }
    parts.push(Buffer.from(']\n'));
    const catalog = Buffer.concat(parts);
    const previous = await readFile(output).catch(() => undefined);
    if (previous?.equals(catalog)) return;
    // Malformed UTF-8 in the existing file can decode to the same replacement character.
    if (catalog.includes('\uFFFD') && previous?.toString('utf8') === catalog.toString('utf8')) return;
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, catalog);
  };
}

/** One scan covers all files in a save burst. Skip a queued scan if a later save supersedes it. */
export function createCatalogRefresh(generate: () => Promise<void>) {
  let pending = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    // Chokidar can suppress further changes for 50 ms after an editor truncates a file.
    clearTimeout(timer);
    const next = setTimeout(() => {
      pending = pending
        .then(() => (timer === next ? generate() : undefined))
        .catch((error: unknown) => console.error(error));
    }, 50);
    timer = next;
  };
}
