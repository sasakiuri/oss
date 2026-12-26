// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import { parseDelimitedRows } from '@/main/shared-infra/files/parseDelimitedRows';
import { participantInputSchema } from '@/shared/ipc/contracts/championship.contract';

const rosterRow = participantInputSchema
  .omit({ id: true, logoPath: true })
  .partial({ affiliation: true })
  .extend({
    externalRowId: z.string().trim().min(1),
    participantId: z.string().uuid().optional(),
    playerName: z.string().trim().min(1),
  });
const nullable = new Set(['startNumber', 'issfId', 'nationCode', 'teamId', 'teamName']);

export function parseRosterCsv(source: string) {
  const [header, ...records] = parseDelimitedRows(source.replace(/^\uFEFF/, '')).filter(
    (row) => !(row.length === 1 && !row[0]?.trim()),
  );
  const fields = header?.map((field) => field.trim()) ?? [];
  for (const required of ['externalRowId', 'playerName'])
    if (!fields.includes(required)) throw new Error(`Missing roster column: ${required}`);
  for (const field of fields)
    if (!Object.hasOwn(rosterRow.shape, field)) throw new Error(`Unknown roster column: ${field}`);
  if (new Set(fields).size !== fields.length) throw new Error('Duplicate roster column');
  if (!records.length) throw new Error('The roster CSV has no data rows');

  const keys = new Set<string>();
  return records.map((cells, index) => {
    if (cells.length !== fields.length) throw new Error(`Roster row ${index + 2} has the wrong number of columns`);
    const entry = Object.fromEntries(
      fields.map((field, column) => {
        const raw = cells[column]!.trim();
        if (field === 'externalRowId') return [field, raw];
        const value = raw.normalize('NFC').replace(/\r\n?/g, '\n');
        if (field === 'participantId') return [field, value || undefined];
        if (field === 'gender') return [field, value.toUpperCase() || 'UNSPECIFIED'];
        if (field === 'entryStatus') return [field, value.toUpperCase() || 'COMPETING'];
        return [field, !value && nullable.has(field) ? null : value];
      }),
    );
    const parsed = rosterRow.safeParse(entry);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new Error(`Roster row ${index + 2}, ${issue.path.join('.')}: ${issue.message}`);
    }
    const row = parsed.data;
    if (keys.has(row.externalRowId)) throw new Error(`Duplicate external row ID: ${row.externalRowId}`);
    keys.add(row.externalRowId);
    return row;
  });
}
