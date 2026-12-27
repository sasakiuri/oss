// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';

import type { DocumentRecord } from '../../src/entities/document/model';

export const documentCatalogPath = '.generated/documents.json';

export async function readDocumentCatalog(): Promise<DocumentRecord[]> {
  return JSON.parse(await readFile(documentCatalogPath, 'utf8')) as DocumentRecord[];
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
