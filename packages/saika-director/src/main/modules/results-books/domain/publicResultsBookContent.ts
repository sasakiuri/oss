// SPDX-License-Identifier: Apache-2.0
import { publicResultsBookFields as publicFields, type StoredResultsBookEdition } from './StoredResultsBookEdition';

/** The listed fields of an item that the stored edition holds. */
function pick<Entry extends object, Key extends keyof Entry>(entry: Entry, keys: readonly Key[]) {
  const output: { [Field in Key]?: Exclude<Entry[Field], undefined> } = {};
  for (const key of keys) {
    const value = entry[key];
    if (value !== undefined) output[key] = value as Exclude<Entry[Key], undefined>;
  }
  return output;
}

/** Select public fields from the stored edition, including snapshots created by earlier versions. */
export function publicResultsBookContent(edition: StoredResultsBookEdition) {
  return {
    ...pick(edition, publicFields.edition),
    championship: pick(edition.championship, publicFields.championship),
    tableOfContents: edition.tableOfContents,
    resultsCertification: { requiredRoles: edition.resultsCertification.requiredRoles },
    competitionOfficials: edition.competitionOfficials.map((official) =>
      pick(official, publicFields.competitionOfficials),
    ),
    entriesByCountry: edition.entriesByCountry.map((entry) => pick(entry, publicFields.entriesByCountry)),
    competitionSchedule: edition.competitionSchedule.map((event) => pick(event, publicFields.competitionSchedule)),
    medallistsByName: edition.medallistsByName.map((entry) => pick(entry, publicFields.medallistsByName)),
    medalsByCountry: edition.medalsByCountry.map((entry) => pick(entry, publicFields.medalsByCountry)),
    newAndEqualledRecords: edition.newAndEqualledRecords.map((record) => ({
      ...pick(record, publicFields.newAndEqualledRecords),
      members: record.members.map((member) => pick(member, publicFields.members)),
    })),
    finalResults: edition.finalResults.map((event) => ({
      ...pick(event, publicFields.finalResults),
      results: event.results.map((result) => pick(result, publicFields.results)),
    })),
  };
}

type PublicResultsBookContent = ReturnType<typeof publicResultsBookContent>;

/** A published edition: its public content with the edition's version and certification. */
/** The bytes of a Results Book JSON file: the document and a final newline. */
export function resultsBookJson(document: ResultsBookDocument): string {
  return `${JSON.stringify(document)}\n`;
}

export type ResultsBookDocument = Omit<PublicResultsBookContent, 'resultsCertification'> & {
  readonly publicationVersion: { readonly bookId: string; readonly number: number; readonly createdAt: string };
  readonly resultsCertification: PublicResultsBookContent['resultsCertification'] & {
    readonly sourceHash: string;
    readonly requiredSigners: readonly { readonly role: string; readonly officialName: string }[];
    readonly signatures: readonly {
      readonly role: string;
      readonly officialName: string;
      readonly statement: string;
      readonly signedAt: string;
      readonly signingEvidence: { readonly method: string } | null;
    }[];
    readonly finalizedBy: string;
    /** When a PDF proof of the edition was prepared, for the proof. */
    readonly preparedAt?: string;
    /** When the edition was certified, for its exports. */
    readonly finalizedAt?: string;
    readonly statement: string;
  };
};
