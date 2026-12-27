import { localeOrderedJson } from '@/main/domain/localeOrderedJson';
import { createHash } from 'node:crypto';
import { requiredText } from '@/main/domain/guards';

export type EvidenceScalar = string | number | boolean | null;
export type EvidenceRecord = Readonly<Record<string, EvidenceScalar>>;

export interface CompetitionEvidenceSummary {
  readonly id: string;
  readonly name: string;
  readonly date: string;
  readonly venue: string;
}

export interface CompetitionEvidenceSection {
  readonly id: string;
  readonly records: readonly EvidenceRecord[];
}

export interface ICompetitionEvidenceSource {
  collect(championshipId: string): readonly CompetitionEvidenceSection[];
}

export interface EvidenceBundleSection extends CompetitionEvidenceSection {
  readonly recordCount: number;
  readonly sha256: string;
}

export interface CompetitionEvidenceBundle {
  readonly format: 'saika-competition-evidence';
  readonly formatVersion: 1;
  readonly generatedAt: string;
  readonly applicationVersion: string;
  readonly championship: CompetitionEvidenceSummary;
  readonly sections: readonly EvidenceBundleSection[];
  readonly bundleSha256: string;
}

export interface ArchiveClock {
  now(): Date;
}

export class CompetitionEvidenceBundleBuilder {
  constructor(
    private readonly applicationVersion: string,
    private readonly clock: ArchiveClock = { now: () => new Date() },
  ) {}

  build(
    championship: CompetitionEvidenceSummary,
    collected: readonly CompetitionEvidenceSection[],
  ): CompetitionEvidenceBundle {
    const sections = collected
      .map((section) => {
        const records = section.records
          .map((record) => ({ record, key: localeOrderedJson(record) }))
          .sort((left, right) => left.key.localeCompare(right.key))
          .map(({ record }) => record);
        return {
          id: requiredText(section.id, 'section.id'),
          records,
          recordCount: records.length,
          sha256: digest(localeOrderedJson(records)),
        };
      })
      .sort((left, right) => left.id.localeCompare(right.id));
    const unsigned = {
      format: 'saika-competition-evidence' as const,
      formatVersion: 1 as const,
      generatedAt: this.clock.now().toISOString(),
      applicationVersion: requiredText(this.applicationVersion, 'applicationVersion'),
      championship,
      sections,
    };
    return { ...unsigned, bundleSha256: digest(localeOrderedJson(unsigned)) };
  }
}

export function serializeEvidenceBundle(bundle: CompetitionEvidenceBundle): string {
  return `${localeOrderedJson(bundle)}\n`;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
