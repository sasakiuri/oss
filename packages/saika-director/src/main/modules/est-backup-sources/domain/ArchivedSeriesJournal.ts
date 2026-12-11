import { SaxesParser } from 'saxes';

import type {
  ArchivedSeriesJournalDto,
  ArchivedSeriesReviewDto,
} from '@/shared/ipc/contracts/estBackupVerification.contract';

type Session = ArchivedSeriesJournalDto['sessions'][number] & { programId?: number };
const sessionFields = ['ScheibenID', 'StarterlistenID', 'StartNr', 'StandNr', 'Trefferzahl'];
const sequenceFields = ['ScheibenID', 'Stellung', 'Treffer'];

/** Index only identity and sequence fields from a retained database export. */
export function readArchivedSeriesJournal(
  content: string,
  readProgram = false,
): { database: string; sessions: Session[] } {
  const xml = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  let database: string | undefined, table: string | undefined, field: string | undefined;
  let row: Map<string, string> | undefined;
  const tables = new Set<string>();
  const sessions = new Map<number, Session>();
  const series = new Map<number, Map<number, Set<number>>>();

  function number(key: string, min = 0) {
    const text = row?.get(key)?.trim() ?? '';
    const value = Number(text);
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min)
      throw new Error('Invalid or missing archive field: ' + key);
    return value;
  }
  function finishRow() {
    const sessionId = number('ScheibenID');
    if (table === 'Scheiben') {
      if (sessions.has(sessionId)) throw new Error('Duplicate archived session identifier');
      sessions.set(sessionId, {
        sessionId,
        listId: number('StarterlistenID'),
        startNumber: number('StartNr'),
        lane: number('StandNr'),
        ...(readProgram && row?.has('DisziplinID') ? { programId: number('DisziplinID') } : {}),
        expectedCount: number('Trefferzahl'),
        observedCount: 0,
        state: 'INCOMPLETE',
        series: [],
      });
    } else {
      const stage = number('Stellung'),
        seq = number('Treffer', 1);
      const stages = series.get(sessionId) ?? new Map<number, Set<number>>();
      const numbers = stages.get(stage) ?? new Set<number>();
      if (numbers.has(seq)) throw new Error('Duplicate sequence in an archived series');
      numbers.add(seq);
      stages.set(stage, numbers);
      series.set(sessionId, stages);
    }
  }
  xml.on('doctype', () => {
    throw new Error('Database archive document types are unsupported');
  });
  xml.on('opentag', (tag) => {
    const name = tag.uri ? '' : tag.local;
    path.push(name);
    if (path.length > 8) throw new Error('Unexpected nesting in the archived database');
    const place = path.join('/'),
      label = tag.attributes.name?.value;
    if (path.length === 1 && name !== 'mysqldump') throw new Error('Expected a database XML dump');
    if (place === 'mysqldump/database') {
      if (database !== undefined || !label) throw new Error('Expected one named archived database');
      database = label;
    } else if (place === 'mysqldump/database/table_data') {
      table = label;
      if (table === 'Scheiben' || table === 'Treffer') {
        if (tables.has(table)) throw new Error('Duplicate archived data table');
        tables.add(table);
      }
    } else if (place === 'mysqldump/database/table_data/row' && (table === 'Scheiben' || table === 'Treffer')) {
      row = new Map();
    } else if (place === 'mysqldump/database/table_data/row/field' && row && label) {
      const fields = table === 'Scheiben' ? sessionFields : sequenceFields;
      if (fields.includes(label) || (readProgram && table === 'Scheiben' && label === 'DisziplinID')) {
        if (row.has(label)) throw new Error('Duplicate field in an archived row');
        field = label;
        row.set(field, '');
      }
    } else if (row) throw new Error('Unexpected element in an archived row');
  });
  function append(text: string) {
    if (row && field) row.set(field, row.get(field) + text);
  }
  xml.on('text', append);
  xml.on('cdata', append);
  xml.on('closetag', () => {
    const place = path.join('/');
    if (place === 'mysqldump/database/table_data/row/field') field = undefined;
    if (place === 'mysqldump/database/table_data/row' && row) {
      finishRow();
      row = undefined;
    }
    if (place === 'mysqldump/database/table_data') table = undefined;
    path.pop();
  });
  xml.write(content).close();
  if (!database || tables.size !== 2 || !sessions.size)
    throw new Error('The archive requires session and sequence tables');
  for (const sessionId of series.keys())
    if (!sessions.has(sessionId)) throw new Error('Sequence belongs to an unknown archived session');
  for (const session of sessions.values()) {
    let contiguous = true;
    for (const [stage, numbers] of [...(series.get(session.sessionId) ?? [])].sort(([a], [b]) => a - b)) {
      const sequences = [...numbers].sort((a, b) => a - b);
      session.series.push({ stage, sequences });
      // The source's published count covers scored stages only.
      if (stage === 0) continue;
      session.observedCount += sequences.length;
      if (sequences.some((n, i) => n !== i + 1)) contiguous = false;
    }
    if (contiguous && session.observedCount === session.expectedCount) session.state = 'COMPLETE';
  }
  return { database, sessions: [...sessions.values()].sort((a, b) => a.sessionId - b.sessionId) };
}

export function reviewArchivedSeries(
  referenceSourceId: string,
  original: string,
  received: string,
): ArchivedSeriesReviewDto {
  const before = readArchivedSeriesJournal(original, true);
  const now = readArchivedSeriesJournal(received, true);
  const baseline = new Map(before.sessions.map((session) => [session.sessionId, session]));
  const sessions: ArchivedSeriesReviewDto['sessions'] = [];
  const keys = ['listId', 'startNumber', 'lane', 'programId'] as const;
  for (const session of now.sessions) {
    const prior = baseline.get(session.sessionId);
    const fields: ArchivedSeriesReviewDto['sessions'][number]['fields'] = prior
      ? keys.filter((key) => session[key] !== prior[key])
      : ['presence'];
    if (fields.length) sessions.push({ sessionId: session.sessionId, fields });
    baseline.delete(session.sessionId);
  }
  for (const sessionId of baseline.keys()) sessions.push({ sessionId, fields: ['presence'] });
  const databaseChanged = before.database !== now.database;
  return {
    referenceSourceId,
    databaseChanged,
    sessions,
    state: databaseChanged || sessions.length ? 'UNCONFIRMED' : 'CONSISTENT',
  };
}
