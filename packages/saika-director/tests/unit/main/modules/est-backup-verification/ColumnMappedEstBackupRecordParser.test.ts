import { describe, expect, it } from 'vitest';

import {
  ColumnMappedEstBackupRecordParser,
  EstBackupRecordParserRegistry,
  CanonicalCsvEstBackupRecordParser,
  type EstBackupColumnMapping,
} from '@/main/modules/est-backup-verification';

import { EstBackupColumnMappingSchema } from '@/shared/ipc/contracts/estBackupVerification.contract';
import { EstBackupParserReferences } from '@/main/modules/est-backup-capture/application/EstBackupParserReferences';

const mapping: EstBackupColumnMapping = {
  delimiter: ';',
  decimalSeparator: ',',
  keyColumn: 'Bib',
  totalScoreColumn: 'Total',
  rankColumn: 'Place',
};
const parse = (source: string, overrides: Partial<EstBackupColumnMapping> = {}) =>
  new EstBackupRecordParserRegistry([new ColumnMappedEstBackupRecordParser({ ...mapping, ...overrides })]).parse(
    'export.csv',
    source,
  );

describe('Column-mapped EST backups', () => {
  it('preserves the saved options and description at the IPC and parser limits', () => {
    const names = Array.from({ length: 1000 }, (_, i) => `shot ${i}`);
    const keyColumn = 'k'.repeat(100);
    const input = { ...mapping, keyColumn: ` ${keyColumn} `, shotScoreColumns: names, seriesScoreColumns: [] };
    expect(EstBackupColumnMappingSchema.parse(input)).toEqual({ ...input, keyColumn });
    const parser = new ColumnMappedEstBackupRecordParser(input);
    const options = { ...mapping, keyColumn, shotScoreColumns: names };
    const refs = new EstBackupParserReferences();
    expect(refs.describe(parser)).toStrictEqual({ adapter: 'MAPPED_DELIMITED_V1', options });
    expect(Object.isFrozen(parser.mapping)).toBe(true);
    expect(Object.isFrozen(parser.mapping.shotScoreColumns)).toBe(true);
    expect(refs.restore(refs.describe(parser)).sourceDescription).toBe(`Mapping ${JSON.stringify(options)}`);
  });

  it.each([
    [{ rankColumn: '    ' }, 'Column names must contain 1 to 100 characters'],
    [{ keyColumn: 'k'.repeat(101) }, 'Column names must contain 1 to 100 characters'],
    [
      { seriesScoreColumns: Array.from({ length: 1001 }, (_, i) => String(i)) },
      'At most 1000 detail columns are supported',
    ],
    [
      { shotScoreColumns: [' 1st '], seriesScoreColumns: ['1st'] },
      'Select different columns for key, total score, and rank',
    ],
    [{ shotScoreColumns: [' Total '] }, 'Select different columns for key, total score, and rank'],
  ] as const)('rejects invalid column selections at both boundaries (%#)', (overrides, message) => {
    const input = { ...mapping, ...overrides };
    expect(EstBackupColumnMappingSchema.safeParse(input).success).toBe(false);
    expect(() => new ColumnMappedEstBackupRecordParser(input)).toThrow(message);
  });

  it('preserves string keys, handles quoted fields and decimal commas, and records the exact mapping', () => {
    const parsed = parse(
      '\uFEFFName;Total;Place;Bib\r\n"Athlete; A";"630,1";1;00101\r\n"Athlete ""B""";629,0;;00102\r\n',
    );
    expect(parsed.records).toEqual([
      { key: '00101', rank: 1, totalScore: 630.1 },
      { key: '00102', rank: null, totalScore: 629 },
    ]);
    expect(parsed.sourceDescription).toBe(`Mapping ${JSON.stringify(mapping)}`);
  });

  it('supports tab-delimited exports without rank and treats column names as explicit selections', () => {
    const parser = new ColumnMappedEstBackupRecordParser({
      ...mapping,
      delimiter: '\t',
      decimalSeparator: '.',
      rankColumn: null,
    });
    expect(
      new EstBackupRecordParserRegistry([parser]).parse('export.TSV', 'Bib\tTotal\tName\n00101\t630.1\tA').records,
    ).toEqual([{ key: '00101', rank: null, totalScore: 630.1 }]);
    expect(() => parse('bib;Total;Place\n001;630,1;1')).toThrow('column named "Bib"');
  });

  it('reads detail columns in the selected order and validates every selected value', () => {
    const columns = { shotScoreColumns: ['First', 'Second'], seriesScoreColumns: ['Series 1'] };
    const source = 'Bib;Total;Place;Second;Series 1;First\n001;20,3;1;10,1;20,3;10,2';
    expect(parse(source, columns).records).toEqual([
      { key: '001', rank: 1, totalScore: 20.3, shotScores: [10.2, 10.1], seriesScores: [20.3] },
    ]);
    expect(parse(source, columns).sourceDescription).toContain('shotScoreColumns');
    expect(() => parse(source.replace('10,2', ''), columns)).toThrow('invalid detail score');
    expect(() => parse(source, { ...columns, shotScoreColumns: ['First', 'First'] })).toThrow('different columns');
    expect(() => parse(source, { ...columns, shotScoreColumns: ['Absent'] })).toThrow('exactly one column');
  });

  it.each([
    ['Bib;Total;Total;Place\n001;630,1;630,1;1', 'exactly one column'],
    ['Bib;Total;Place\n001;630,1;1;extra', 'fields'],
    ['Bib;Total;Place\n001;630,1', 'fields'],
    ['Bib;Total;Place\n001;630.1;1', 'decimal separator'],
    ['Bib;Total;Place\n001;6e2;1', 'invalid total score'],
    ['Bib;Total;Place\n001;0x10;1', 'invalid total score'],
    ['Bib;Total;Place\n001;1.234,5;1', 'invalid total score'],
    ['Bib;Total;Place\n001;630,1;0', 'invalid rank'],
    ['Bib;Total;Place\n001;630,1;1\n 001 ;630,1;1', 'Duplicate EST backup key'],
    ['Bib;Total;Place\n"001;630,1;1', 'unterminated'],
  ])('rejects malformed or ambiguous export %s', (source, error) => {
    expect(() => parse(source)).toThrow(error);
  });

  it('rejects overlapping mappings and ambiguous parser registration rather than choosing by order', () => {
    expect(() => new ColumnMappedEstBackupRecordParser({ ...mapping, totalScoreColumn: 'Bib' })).toThrow(
      'different columns',
    );
    const registry = new EstBackupRecordParserRegistry([
      new CanonicalCsvEstBackupRecordParser(),
      new ColumnMappedEstBackupRecordParser(mapping),
    ]);
    expect(() => registry.parse('export.csv', 'Bib;Total;Place\n001;630,1;1')).toThrow('select a single format');
  });
});
