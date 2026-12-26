// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';

import type { DocumentRecord } from '../../src/entities/document/model';

export const documentCatalogPath = '.generated/documents.json';

export async function readDocumentCatalog(): Promise<DocumentRecord[]> {
  return JSON.parse(await readFile(documentCatalogPath, 'utf8')) as DocumentRecord[];
}
