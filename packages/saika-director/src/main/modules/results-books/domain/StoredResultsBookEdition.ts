// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

import type { ResultsBookContentV1 } from './composeResultsBook';

/** Field names of a content section's items; a renamed content field fails the type check here. */
type Keys<T> = readonly (keyof T & string)[];
type Item<K extends keyof ResultsBookContentV1> = ResultsBookContentV1[K] extends readonly (infer T)[] ? T : never;
type FinalResult = Item<'finalResults'>;
type NewRecord = Item<'newAndEqualledRecords'>;

/** The public fields of an edition and of each item of its sections, in the order they are published. */
export const publicResultsBookFields = {
  edition: [
    'format',
    'formatVersion',
    'ruleReference',
    'nameFormat',
    'eventOrderBasis',
  ] satisfies Keys<ResultsBookContentV1>,
  championship: ['id', 'name', 'date', 'venue'],
  competitionOfficials: ['role', 'officialName', 'organization'] satisfies Keys<Item<'competitionOfficials'>>,
  entriesByCountry: ['nationCode', 'athleteCount', 'entryCount'] satisfies Keys<Item<'entriesByCountry'>>,
  competitionSchedule: ['eventId', 'eventName', 'eventType', 'scheduledStartAt'] satisfies Keys<
    Item<'competitionSchedule'>
  >,
  medallistsByName: ['eventId', 'eventName', 'medal', 'name', 'nationCode'] satisfies Keys<Item<'medallistsByName'>>,
  medalsByCountry: ['nationCode', 'gold', 'silver', 'bronze', 'total'] satisfies Keys<Item<'medalsByCountry'>>,
  newAndEqualledRecords: [
    'code',
    'resultBasis',
    'eventName',
    'subjectKind',
    'subjectName',
    'nationCode',
    'scoreX10',
    'achievedAt',
    'officialResultRevision',
  ] satisfies Keys<NewRecord>,
  members: ['playerName', 'familyName', 'nationCode', 'scoreX10'] satisfies Keys<NewRecord['members'][number]>,
  finalResults: [
    'eventId',
    'eventName',
    'eventType',
    'scope',
    'rulePackId',
    'rulePackFingerprint',
    'snapshotRevision',
    'officialPublicationRevision',
    'publicationCurrent',
  ] satisfies Keys<FinalResult>,
  results: [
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
  ] satisfies Keys<FinalResult['results'][number]>,
} as const;

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A field of a stored edition; a value that is not a string, number, boolean or null reads as absent. */
const field = z.union([z.string(), z.number(), z.boolean(), z.null()]).optional().catch(undefined);

function fields<const Key extends string>(keys: readonly Key[]) {
  return Object.fromEntries(keys.map((key) => [key, field])) as Record<Key, typeof field>;
}

/** An object of a stored edition with its other fields kept; any other value reads as an object without fields. */
function object<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.preprocess((value) => (isObject(value) ? value : {}), z.looseObject(shape));
}

/** A list of a stored edition; any other value reads as an empty list. */
function list<Entry extends z.ZodType>(entry: Entry) {
  return z.array(entry).catch([]);
}

/** A list of names; its entries that are not strings are left out. */
const names = z
  .array(z.unknown())
  .catch([])
  .transform((values) => values.filter((value) => typeof value === 'string'));

/**
 * The content of a stored Results Book edition, as its public fields are read. Every shape Director has stored
 * parses: the empty and reference-only editions of earlier migrations, the first shape (records without a subject
 * kind or members, events without a Rule Pack), and the shapes since. Other fields are kept as stored, and a value
 * of an unexpected kind reads as absent or empty, so any JSON content parses and older editions read as before.
 */
export const storedResultsBookEditionSchema = object({
  ...fields(publicResultsBookFields.edition),
  championship: object(fields(publicResultsBookFields.championship)),
  tableOfContents: names,
  resultsCertification: object({ requiredRoles: names }),
  competitionOfficials: list(object(fields(publicResultsBookFields.competitionOfficials))),
  entriesByCountry: list(object(fields(publicResultsBookFields.entriesByCountry))),
  competitionSchedule: list(object(fields(publicResultsBookFields.competitionSchedule))),
  medallistsByName: list(object(fields(publicResultsBookFields.medallistsByName))),
  medalsByCountry: list(object(fields(publicResultsBookFields.medalsByCountry))),
  newAndEqualledRecords: list(
    object({
      ...fields(publicResultsBookFields.newAndEqualledRecords),
      members: list(object(fields(publicResultsBookFields.members))),
    }),
  ),
  finalResults: list(
    object({
      ...fields(publicResultsBookFields.finalResults),
      results: list(object(fields(publicResultsBookFields.results))),
    }),
  ),
});

export type StoredResultsBookEdition = z.output<typeof storedResultsBookEditionSchema>;

/** Reads the stored content of an edition. */
export function readStoredResultsBookEdition(contentJson: string): StoredResultsBookEdition {
  return storedResultsBookEditionSchema.parse(JSON.parse(contentJson));
}
