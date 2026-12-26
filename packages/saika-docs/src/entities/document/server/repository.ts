// SPDX-License-Identifier: Apache-2.0
import 'server-only';

import records from '../../../../.generated/documents.json';
import type { DocumentRecord, SearchDocument } from '../model';
import { createNavigation } from '../navigation';

const bySlug = new Map<string, DocumentRecord>(records.map((doc) => [doc.slug.join('/'), doc]));
export const { groups: navigationGroups, adjacentDocuments } = createNavigation(records);

export function getDocuments(): DocumentRecord[] {
  return records;
}

export function getDocument(slug: string[]): DocumentRecord | undefined {
  return bySlug.get(slug.join('/'));
}

export function getSearchDocuments(): SearchDocument[] {
  return getDocuments().flatMap((document) => [
    { id: document.href, title: document.title, section: '', text: document.text },
    ...document.headings.map((heading) => ({
      id: `${document.href}#${heading.id}`,
      title: document.title,
      section: heading.text,
      text: '',
    })),
  ]);
}
