// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { allMigrations } from '@/main/infrastructure/database/migrations';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';
import { renderResultsBookHtml } from '@/main/modules/results-books/domain/renderResultsBookHtml';
import { storedResultsBookEditionSchema } from '@/main/modules/results-books/domain/StoredResultsBookEdition';

import certifiedIndividualResult from './certified-individual-result.json';
import {
  appointCertifiers,
  CHAMPIONSHIP_ID,
  EVENT_ID,
  PARTICIPANT_ID,
  RESULT_ID,
  resultsBookFixture,
  SNAPSHOT_REVISION,
} from './resultsBookFixture';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const tableOfContents = [
  'Results Certification',
  'Competition Officials',
  'Entries by Country',
  'Competition Schedule',
  'Medallists by Name',
  'Medals by Country',
  'New and Equalled Records',
  'Final Results',
];

const result = {
  rank: 1,
  resultId: RESULT_ID,
  participantId: PARTICIPANT_ID,
  subjectKind: 'INDIVIDUAL',
  name: 'Aiko Sato',
  familyName: 'SATO',
  bibNumber: '101',
  issfId: 'ISSF-101',
  nationCode: 'JPN',
  entryStatus: 'COMPETING',
  totalScore: 632.4,
  classificationCode: null,
  resultStatus: 'confirmed',
  remarks: '',
};

/** The first edition shape: records without a subject kind or members, events without a Rule Pack. */
const firstShape = {
  format: 'saika-issf-results-book',
  formatVersion: 1,
  ruleReference: 'ISSF 6.14.4',
  championship: { id: CHAMPIONSHIP_ID, name: 'ISSF Championship', date: '2026-09-02', venue: 'Range A' },
  tableOfContents,
  resultsCertification: { requiredRoles: ['TECHNICAL_DELEGATE', 'JURY_CHAIR'], signatures: [] },
  competitionOfficials: [{ role: 'TECHNICAL_DELEGATE', officialName: 'TD A', organization: null }],
  entriesByCountry: [{ nationCode: 'JPN', athleteCount: 1, entryCount: 1 }],
  competitionSchedule: [
    { eventId: EVENT_ID, eventName: '10m Air Rifle Women', eventType: 'AR60W', scheduledStartAt: null },
  ],
  medallistsByName: [
    { eventId: EVENT_ID, eventName: '10m Air Rifle Women', medal: 'GOLD', name: 'Aiko Sato', nationCode: 'JPN' },
  ],
  medalsByCountry: [{ nationCode: 'JPN', gold: 1, silver: 0, bronze: 0, total: 1 }],
  newAndEqualledRecords: [
    {
      code: 'WR',
      resultBasis: 'QUALIFICATION',
      eventName: '10m Air Rifle Women',
      subjectName: 'Aiko Sato',
      nationCode: 'JPN',
      scoreX10: 6324,
      achievedAt: '2026-09-02T06:00:00.000Z',
      officialResultRevision: SNAPSHOT_REVISION,
    },
  ],
  finalResults: [
    {
      eventId: EVENT_ID,
      eventName: '10m Air Rifle Women',
      eventType: 'AR60W',
      scope: 'QUALIFICATION',
      snapshotRevision: SNAPSHOT_REVISION,
      officialPublicationRevision: SNAPSHOT_REVISION,
      publicationCurrent: true,
      projectionIssue: null,
      results: [result],
    },
  ],
  nameFormat: 'FAMILY NAME, full Given name; Bib Number; IOC nation code',
  eventOrderBasis: 'Championship event sort order must be configured in ISSF 6.14.4(i) order',
};

/** Records name their subject kind and Team members; events name their Rule Pack unless the projection failed. */
const ruleShape = {
  ...firstShape,
  newAndEqualledRecords: [
    {
      ...firstShape.newAndEqualledRecords[0],
      subjectKind: 'TEAM',
      subjectName: 'Japan',
      members: [
        {
          participantId: PARTICIPANT_ID,
          playerName: 'Aiko Sato',
          familyName: 'Sato',
          nationCode: 'JPN',
          gender: 'F',
          entryStatus: 'COMPETING',
          scoreX10: 6324,
          classificationCode: null,
          decisionCount: 0,
        },
      ],
    },
  ],
  finalResults: [
    {
      ...firstShape.finalResults[0],
      rulePackId: 'ISSF:2026:AR60:QUALIFICATION',
      rulePackFingerprint: 'c'.repeat(64),
    },
    {
      eventId: '77777777-7777-4777-8777-777777777777',
      eventName: '10m Air Pistol Men',
      eventType: 'AP60M',
      scope: 'FINAL',
      snapshotRevision: null,
      officialPublicationRevision: null,
      publicationCurrent: false,
      projectionIssue: 'Final results are not available',
      results: [],
    },
  ],
};

/** Content Director never wrote: private fields and values of other types, as hand-made or foreign editions hold. */
const foreignShape = {
  evidenceReference: 'Office exhibit 19',
  championship: { name: 'Spring meeting', caseFile: 'Office exhibit 19', venue: { hall: 2 } },
  tableOfContents: ['Records', { evidence: 'Office exhibit 19' }],
  resultsCertification: { requiredRoles: 'TECHNICAL_DELEGATE' },
  competitionOfficials: 'none',
  medalsByCountry: [null, 'JPN', { nationCode: 'JPN', gold: '1', total: true }],
  finalResults: [
    {
      eventName: 'Historical event',
      scope: 2,
      projectionIssue: 'Office exhibit 19',
      results: [{ name: 'Example Athlete', rank: '1', totalScore: 410, bibNumber: { note: 'Office exhibit 19' } }, 7],
    },
  ],
  newAndEqualledRecords: [
    { code: 'NR', scoreX10: '4100', members: [{ playerName: 'Example Athlete', decisionCount: 2 }, 'x'] },
  ],
};

describe('Stored Results Book editions', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  /** The content the current version writes for the fixture championship. */
  async function currentShape() {
    const fixture = resultsBookFixture();
    try {
      await appointCertifiers(fixture.service);
      const book = (await fixture.service.generateBook(CHAMPIONSHIP_ID, 'Registrar')).books[0]!;
      return JSON.parse(fixture.repository.findBookById(book.id)!.contentJson) as unknown;
    } finally {
      fixture.database.close();
    }
  }

  it('stores the event, participant, result and score read by the individual publication display', async () => {
    expect(await currentShape()).toMatchObject(certifiedIndividualResult);
  });

  it('exports and renders certified editions of every stored shape as before', async () => {
    const shapes: Record<string, unknown> = {
      empty: {},
      referenceOnly: { finalResults: [{ eventType: 'R300_STD60_ELIMINATION' }] },
      first: firstShape,
      rule: ruleShape,
      current: await currentShape(),
      foreign: foreignShape,
    };
    const fixture = resultsBookFixture('COMPETING', [], undefined, 96);
    database = fixture.database;
    const ids = Object.keys(shapes).map((_, index) => `00000000-0000-4000-8000-00000000000${index}`);
    Object.values(shapes).forEach((content, index) => {
      const id = ids[index]!;
      database!
        .prepare('INSERT INTO results_book_versions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(
          id,
          CHAMPIONSHIP_ID,
          index + 1,
          SNAPSHOT_REVISION,
          JSON.stringify(content),
          '[]',
          '[]',
          'Registrar',
          '2026-09-02T08:00:00.000Z',
        );
      database!
        .prepare('INSERT INTO results_book_finalizations VALUES (?, ?, ?, ?, ?, ?)')
        .run(`final-${id}`, id, SNAPSHOT_REVISION, 'Certified', 'Chair', '2026-09-02T09:00:00.000Z');
    });
    new MigrationRunner(database).run(allMigrations);

    const outputs: Record<string, { json: string; html: string }> = {};
    for (const [index, name] of Object.keys(shapes).entries()) {
      await fixture.service.exportBook(ids[index]!, 'JSON', 'ARCHIVE');
      const json = fixture.written.content;
      await fixture.service.exportBook(ids[index]!, 'HTML', 'ARCHIVE');
      const document = fixture.documentExporter.export.mock.calls.at(-1)![0];
      outputs[name] = { json: sha256(json), html: sha256(renderResultsBookHtml(document)) };
    }

    expect(JSON.parse(fixture.written.content).finalResults).toEqual([
      {
        eventName: 'Historical event',
        scope: 2,
        results: [{ name: 'Example Athlete', rank: '1', totalScore: 410 }, {}],
      },
    ]);
    expect(outputs).toEqual({
      empty: {
        json: 'd0da885afcb3f8d97fedada2de60f795e119bf52affd511f657326f09985749c',
        html: 'f58991c456125f15f475e69aa41f9b96f686dcf7945e851fa179a5b93f79844e',
      },
      referenceOnly: {
        json: '82f10d8d8ed456f06874d166b54e2617a2c88a84d75c52f5a6f8278a79abf7c9',
        html: '716d72eafc228e56c5bbf58d537946c06035b0d152471de9a106feed9be8c2c7',
      },
      first: {
        json: '54178a9ad5a62d101e36d2fd183dc86952bf322dd6f4036356734fd7c26f1e57',
        html: 'df11d80a9b94686148edd715a110b9125ba264d58b25b0563232535a27bbdfba',
      },
      rule: {
        json: '7738374e8937d3e89226802721e42711fbcedbf13710774477c2ed9fd8ac74f8',
        html: '3cac232a3f62c9f3db3ebf743cd9ef006224f0ab7cd6d4adf02dda5731e4645a',
      },
      current: {
        json: '2417b1daf0c6df49a9048b6786c2ea1a4a29c07299e4fb9e19a5c5004f1ac2f5',
        html: '7eeb31c2c3866300904773a5ec91a3e228e827269d5e88b6d897e3b9a2cc50f8',
      },
      foreign: {
        json: '4b837d3256c036063dd0aeff2986925810f4dc3f1f7a2f1c41fbe7269e6cbefc',
        html: '6e5b1936d5a5c8f455f500158ed7393da0e8c4c6c1c21af4d3a5391c8a6b0be7',
      },
    });
  });

  it('parses each written shape with all its fields, and any other JSON as an edition without them', async () => {
    for (const shape of [ruleShape, await currentShape()])
      expect(storedResultsBookEditionSchema.parse(shape)).toEqual(shape);
    // The first shape's records had no members; an absent list reads as empty.
    expect(storedResultsBookEditionSchema.parse(firstShape)).toEqual({
      ...firstShape,
      newAndEqualledRecords: [{ ...firstShape.newAndEqualledRecords[0], members: [] }],
    });
    const empty = {
      championship: {},
      tableOfContents: [],
      resultsCertification: { requiredRoles: [] },
      competitionOfficials: [],
      entriesByCountry: [],
      competitionSchedule: [],
      medallistsByName: [],
      medalsByCountry: [],
      newAndEqualledRecords: [],
      finalResults: [],
    };
    for (const content of [{}, [], null, 'edition', 7])
      expect(storedResultsBookEditionSchema.parse(content)).toEqual(empty);
  });
});
