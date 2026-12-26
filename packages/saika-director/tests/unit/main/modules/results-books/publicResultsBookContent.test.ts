// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';

import {
  publicResultsBookContent,
  resultsBookJson,
  type ResultsBookDocument,
} from '@/main/modules/results-books/domain/publicResultsBookContent';
import { storedResultsBookEditionSchema } from '@/main/modules/results-books/domain/StoredResultsBookEdition';

it('selects public fields from historical snapshots, including nested entries and members', () => {
  const privateReference = 'Office exhibit 19';
  const document = publicResultsBookContent(
    storedResultsBookEditionSchema.parse({
      evidenceReference: privateReference,
      championship: { name: 'Spring meeting', caseFile: privateReference },
      tableOfContents: ['Records', { evidence: privateReference }],
      resultsCertification: { requiredRoles: ['TECHNICAL_DELEGATE'], notes: privateReference },
      finalResults: [
        {
          eventName: 'Historical event',
          projectionIssue: privateReference,
          results: [
            {
              name: 'Example Athlete',
              totalScore: 410,
              explanation: privateReference,
              bibNumber: { note: privateReference },
            },
          ],
        },
      ],
      newAndEqualledRecords: [
        {
          code: 'NR',
          members: [{ playerName: 'Example Athlete', scoreX10: 4100, decisionCount: 2, evidence: privateReference }],
        },
      ],
    }),
  );
  expect(document.championship).toEqual({ name: 'Spring meeting' });
  expect(document.tableOfContents).toEqual(['Records']);
  expect(document.finalResults).toEqual([
    { eventName: 'Historical event', results: [{ name: 'Example Athlete', totalScore: 410 }] },
  ]);
  expect(document.newAndEqualledRecords).toEqual([
    { code: 'NR', members: [{ playerName: 'Example Athlete', scoreX10: 4100 }] },
  ]);
  expect(JSON.stringify(document)).not.toContain(privateReference);
});

it('writes a JSON book as the document text and one final newline', () => {
  const document = { championship: { name: 'Spring meeting' }, finalResults: [] } as unknown as ResultsBookDocument;
  expect(resultsBookJson(document)).toBe('{"championship":{"name":"Spring meeting"},"finalResults":[]}\n');
});
