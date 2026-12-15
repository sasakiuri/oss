// SPDX-License-Identifier: MIT
import type { ResultsBookContentV1 } from './composeResultsBook';

type Row = Record<string, unknown>;
/** Field names of a content section's items; a renamed content field fails the type check here. */
type Keys<T> = readonly (keyof T & string)[];
type Item<K extends keyof ResultsBookContentV1> = ResultsBookContentV1[K] extends readonly (infer T)[] ? T : never;
type FinalResultRow = Item<'finalResults'>['results'][number];

function row(value: unknown): Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {};
}

function fields(value: unknown, keys: readonly string[]): Row {
  const source = row(value);
  const output: Row = {};
  for (const key of keys) {
    const item = source[key];
    if (item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
      output[key] = item;
    }
  }
  return output;
}

function list(value: unknown, project: (item: Row) => Row): Row[] {
  return Array.isArray(value) ? value.map((item) => project(row(item))) : [];
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** Select public fields from the stored edition, including snapshots created by earlier versions. */
export function publicResultsBookContent(snapshot: unknown) {
  const source = row(snapshot);
  return {
    ...fields(source, [
      'format',
      'formatVersion',
      'ruleReference',
      'nameFormat',
      'eventOrderBasis',
    ] satisfies Keys<ResultsBookContentV1>),
    championship: fields(source.championship, ['id', 'name', 'date', 'venue']),
    tableOfContents: strings(source.tableOfContents),
    resultsCertification: { requiredRoles: strings(row(source.resultsCertification).requiredRoles) },
    competitionOfficials: list(source.competitionOfficials, (official) =>
      fields(official, ['role', 'officialName', 'organization'] satisfies Keys<Item<'competitionOfficials'>>),
    ),
    entriesByCountry: list(source.entriesByCountry, (entry) =>
      fields(entry, ['nationCode', 'athleteCount', 'entryCount'] satisfies Keys<Item<'entriesByCountry'>>),
    ),
    competitionSchedule: list(source.competitionSchedule, (event) =>
      fields(event, ['eventId', 'eventName', 'eventType', 'scheduledStartAt'] satisfies Keys<
        Item<'competitionSchedule'>
      >),
    ),
    medallistsByName: list(source.medallistsByName, (entry) =>
      fields(entry, ['eventId', 'eventName', 'medal', 'name', 'nationCode'] satisfies Keys<Item<'medallistsByName'>>),
    ),
    medalsByCountry: list(source.medalsByCountry, (entry) =>
      fields(entry, ['nationCode', 'gold', 'silver', 'bronze', 'total'] satisfies Keys<Item<'medalsByCountry'>>),
    ),
    newAndEqualledRecords: list(source.newAndEqualledRecords, (record) => ({
      ...fields(record, [
        'code',
        'resultBasis',
        'eventName',
        'subjectKind',
        'subjectName',
        'nationCode',
        'scoreX10',
        'achievedAt',
        'officialResultRevision',
      ] satisfies Keys<Item<'newAndEqualledRecords'>>),
      members: list(record.members, (member) =>
        fields(member, ['playerName', 'familyName', 'nationCode', 'scoreX10'] satisfies Keys<
          Item<'newAndEqualledRecords'>['members'][number]
        >),
      ),
    })),
    finalResults: list(source.finalResults, (event) => ({
      ...fields(event, [
        'eventId',
        'eventName',
        'eventType',
        'scope',
        'rulePackId',
        'rulePackFingerprint',
        'snapshotRevision',
        'officialPublicationRevision',
        'publicationCurrent',
      ] satisfies Keys<Item<'finalResults'>>),
      results: list(event.results, (result) =>
        fields(result, [
          'rank',
          'resultId',
          'participantId',
          'subjectKind',
          'name',
          'familyName',
          'bibNumber',
          'issfId',
          'nationCode',
          'entryStatus',
          'totalScore',
          'classificationCode',
          'resultStatus',
          'remarks',
        ] satisfies Keys<FinalResultRow>),
      ),
    })),
  };
}
