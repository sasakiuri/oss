import { readinessSource } from '../../../../helpers/resultListSnapshot';
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { allMigrations } from '@/main/infrastructure/database/migrations';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';
import { ResultPublicationService } from '@/main/modules/result-publication/application/ResultPublicationService';
import { ResultPublication } from '@/main/modules/result-publication/domain/ResultPublication';
import { createProtestRegisteredEntry } from '@/main/modules/result-publication/domain/ResultPublicationEntry';
import { SqliteResultPublicationRepository } from '@/main/modules/result-publication/infra/SqliteResultPublicationRepository';

import { migratedDatabase, seedChampionship, seedEvent } from '../../../../helpers/database';
import { manualSigning } from '../../../../helpers/officialSigning';

const REVISION = 'a'.repeat(64);

describe('SqliteResultPublicationRepository', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  function setup(version?: number, eventId = 'event-1') {
    database = migratedDatabase(version);
    database.pragma('foreign_keys = ON');
    seedChampionship(database, { id: 'championship-1', name: 'Meet', date: '2026-08-29', venue: 'Range' });
    seedEvent(database, {
      id: eventId,
      championship_id: 'championship-1',
      name: 'Qualification',
      event_type: 'BR60S',
      round: 'Qualification',
      sort_order: 0,
    });
    return new SqliteResultPublicationRepository(database);
  }

  it('records the receipt atomically and reads only its original portion of the journal after it advances', async () => {
    const eventId = crypto.randomUUID();
    const repository = setup(undefined, eventId);
    const db = database!;
    let snapshotRevision = REVISION;
    const clerk = crypto.randomUUID();
    const input = {
      eventId,
      resultScope: 'QUALIFICATION' as const,
      officialName: 'Clerk',
      expectedPublicationRevision: '0',
      commandId: crypto.randomUUID(),
      posting: { snapshotRevision, location: 'Office' },
    };
    const service = new ResultPublicationService(
      repository,
      readinessSource({
        getCurrent: () => ({
          supported: true,
          snapshotRevision,
          rows: [],
          resultCount: 1,
          approvalId: null,
          approvalSnapshotRevision: null,
          verificationIssues: [],
        }),
      }),
      { resolve: () => ({ scoreProtestWindowMs: 600_000 }) },
      manualSigning(),
    );
    db.exec(
      "CREATE TEMP TRIGGER refuse_receipt BEFORE INSERT ON result_publication_entries BEGIN SELECT RAISE(ABORT, 'busy office'); END",
    );
    await expect(service.publishPreliminary(input, clerk)).rejects.toThrow('busy office');
    expect(repository.findByEvent(eventId, 'QUALIFICATION')).toEqual([]);
    db.exec('DROP TRIGGER refuse_receipt');
    const first = await service.publishPreliminary(input, clerk);
    snapshotRevision = 'c'.repeat(64);
    const revised = await service.publishPreliminary(
      {
        ...input,
        commandId: crypto.randomUUID(),
        expectedPublicationRevision: '1',
        posting: { ...input.posting, snapshotRevision },
      },
      clerk,
    );
    expect(revised.history).toHaveLength(2);
    expect(await service.publishPreliminary(input, clerk)).toEqual(first);
    expect((await service.getStatus(eventId, 'QUALIFICATION')).history).toEqual(revised.history);
    await expect(service.publishPreliminary(input, crypto.randomUUID())).rejects.toMatchObject({
      code: 'PUBLICATION_002',
    });
  });

  it('round-trips an append-only publication journal', () => {
    const repository = setup();
    let publication = ResultPublication.empty('event-1', 'QUALIFICATION');
    const preliminary = publication.publishPreliminary({
      snapshotRevision: REVISION,
      postedAt: new Date('2026-08-29T01:00:00.000Z'),
      protestWindowMs: 600_000,
      officialName: 'RTS Officer',
    });
    repository.append(preliminary, '0');
    publication = ResultPublication.reconstruct(
      'event-1',
      'QUALIFICATION',
      repository.findByEvent('event-1', 'QUALIFICATION'),
    );
    const protest = publication.registerProtest({
      protestReference: 'P-001',
      registeredAt: new Date('2026-08-29T01:05:00.000Z'),
    });
    repository.append(protest, '1');

    const restored = ResultPublication.reconstruct(
      'event-1',
      'QUALIFICATION',
      repository.findByEvent('event-1', 'QUALIFICATION'),
    );

    expect(restored.stateAt(new Date('2026-08-29T01:10:00.000Z'))).toEqual(
      expect.objectContaining({ status: 'PROTEST_PENDING', openProtestReferences: ['P-001'] }),
    );
  });

  it.each([null, crypto.randomUUID()])(
    'replays a revised posting, its ruling by %s and the official list',
    (recorderActorId) => {
      const repository = setup();
      const minutes = (minute: number) => new Date(Date.UTC(2026, 7, 29, 1, minute));
      const posting = { protestWindowMs: 600_000, officialName: 'Clerk' };
      const revision = 'b'.repeat(64);
      let journal = ResultPublication.empty('event-1', 'QUALIFICATION');
      journal = journal.with(
        journal.publishPreliminary({ ...posting, snapshotRevision: REVISION, postedAt: minutes(0) }),
      );
      journal = journal.with(journal.registerProtest({ protestReference: 'P-1', registeredAt: minutes(5) }));
      journal = journal.with(
        journal.resolveProtest({
          protestReference: 'P-1',
          resolution: 'Corrected',
          officialName: 'Jury',
          resolvedAt: minutes(6),
        }),
      );
      const revised = journal.publishPreliminary({ ...posting, snapshotRevision: revision, postedAt: minutes(30) });
      expect(revised.protestEndsAt).toBeNull();
      journal = journal.with(revised);
      const ruling = journal.recordDeadlineRuling({
        preliminaryId: revised.id,
        protestEndsAt: minutes(40),
        recordedAt: minutes(31),
        issuedBy: 'Jury President',
        ruleReference: '6.16.4',
        reason: 'Revised list posted',
        evidenceReference: 'Ruling 1',
        recordedBy: 'Clerk',
        recorderActorId,
      });
      journal = journal.with(ruling!);
      journal = journal.with(
        journal.publishOfficial({
          currentSnapshotRevision: revision,
          approvalSnapshotRevision: revision,
          approvalId: 'approval-1',
          officialName: 'Jury',
          publishedAt: minutes(40),
        }),
      );
      journal.entries.forEach((entry, index) => repository.append(entry, String(index)));

      const entries = repository.findByEvent('event-1', 'QUALIFICATION');
      expect(entries).toStrictEqual(journal.entries);
      expect(ResultPublication.reconstruct('event-1', 'QUALIFICATION', entries).stateAt(minutes(41))).toMatchObject({
        status: 'OFFICIAL',
        protestEndsAt: minutes(40),
        approvalId: 'approval-1',
      });
    },
  );

  it('commits only one of two different postings prepared from the same journal revision', () => {
    const repository = setup();
    const prepare = (scope: 'QUALIFICATION' | 'FINAL', snapshotRevision: string) =>
      ResultPublication.empty('event-1', scope).publishPreliminary({
        snapshotRevision,
        postedAt: new Date('2026-08-29T01:00:00Z'),
        protestWindowMs: 600_000,
        officialName: 'Clerk',
      });
    const winner = prepare('QUALIFICATION', REVISION);
    const other = prepare('QUALIFICATION', 'b'.repeat(64));
    repository.append(winner, '0');
    repository.append(prepare('FINAL', REVISION), '0');
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(() => repository.append(other, '0')).toThrow(/publication journal changed/i);
    }
    expect(repository.findByEvent('event-1', 'QUALIFICATION')).toEqual([winner]);
  });

  it('preserves actual posting facts separately from the entry timestamp', () => {
    const repository = setup();
    const entry = ResultPublication.empty('event-1', 'QUALIFICATION').publishPreliminary({
      snapshotRevision: REVISION,
      postedAt: new Date('2026-08-29T01:00:00Z'),
      recordedAt: new Date('2026-08-29T01:04:00Z'),
      protestWindowMs: 600_000,
      officialName: 'RTS Officer',
      postingLocation: 'Main scoreboard',
      postingReference: 'List 17',
    });
    repository.append(entry, '0');
    expect(repository.findByEvent('event-1', 'QUALIFICATION')).toEqual([entry]);
  });

  it('retains old posting payloads and append order through migration, and distinguishes an unreviewed revision from an issued official result', () => {
    const repository = setup(91);
    const db = database!;
    const posting = ResultPublication.empty('event-1', 'QUALIFICATION').publishPreliminary({
      snapshotRevision: REVISION,
      postedAt: new Date('2026-08-29T01:00:00Z'),
      protestWindowMs: 600_000,
      officialName: 'Clerk',
    });
    const revisedId = crypto.randomUUID();
    const revised = {
      ...posting,
      id: revisedId,
      preliminaryId: revisedId,
      snapshotRevision: 'b'.repeat(64),
      postedAt: new Date('2026-08-29T01:12:00Z'),
      recordedAt: new Date('2026-08-29T01:13:00Z'),
      protestEndsAt: new Date('2026-08-29T01:22:00Z'),
    };
    repository.append(posting, '0');
    repository.append(revised, '1');
    const rows = () => db.prepare('SELECT rowid, * FROM result_publication_entries ORDER BY rowid').all();
    const before = rows();
    new MigrationRunner(db).run(allMigrations);
    expect(rows()).toEqual(before);
    const read = () =>
      ResultPublication.reconstruct('event-1', 'QUALIFICATION', repository.findByEvent('event-1', 'QUALIFICATION'));
    expect(read().stateAt(revised.recordedAt)).toMatchObject({ status: 'DEADLINE_REVIEW', protestEndsAt: null });
    // A journal already finalized in the previous version must still replay.
    repository.append(
      {
        id: crypto.randomUUID(),
        type: 'OFFICIAL_PUBLISHED',
        eventId: posting.eventId,
        resultScope: posting.resultScope,
        preliminaryId: revisedId,
        recordedAt: revised.protestEndsAt,
        snapshotRevision: revised.snapshotRevision,
        approvalId: 'approval',
        officialName: 'Official',
      },
      '2',
    );
    expect(read().stateAt(revised.protestEndsAt)).toMatchObject({
      status: 'OFFICIAL',
      protestEndsAt: revised.protestEndsAt,
    });
    expect(() => db.prepare('DELETE FROM events WHERE id = ?').run(posting.eventId)).toThrow();
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('prevents update and delete of journal entries', () => {
    const repository = setup();
    const preliminary = ResultPublication.empty('event-1', 'QUALIFICATION').publishPreliminary({
      snapshotRevision: REVISION,
      postedAt: new Date('2026-08-29T01:00:00.000Z'),
      protestWindowMs: 600_000,
      officialName: 'RTS Officer',
    });
    repository.append(preliminary, '0');

    expect(() => database?.prepare('UPDATE result_publication_entries SET recorded_at = recorded_at').run()).toThrow(
      'append-only',
    );
    expect(() => database?.prepare('DELETE FROM result_publication_entries').run()).toThrow('append-only');
  });

  it('uses append order even if the system clock moves backwards', () => {
    const repository = setup();
    let publication = ResultPublication.empty('event-1', 'QUALIFICATION');
    const preliminary = publication.publishPreliminary({
      snapshotRevision: REVISION,
      postedAt: new Date('2026-08-29T01:00:00.000Z'),
      protestWindowMs: 600_000,
      officialName: 'RTS Officer',
    });
    repository.append(preliminary, '0');
    publication = ResultPublication.reconstruct('event-1', 'QUALIFICATION', [preliminary]);
    const protest = publication.registerProtest({
      protestReference: 'P-001',
      registeredAt: new Date('2026-08-29T01:05:00.000Z'),
    });
    repository.append(protest, '1');
    publication = ResultPublication.reconstruct('event-1', 'QUALIFICATION', [preliminary, protest]);
    repository.append(
      publication.resolveProtest({
        protestReference: 'P-001',
        resolution: 'Score confirmed',
        officialName: 'Jury Member',
        resolvedAt: new Date('2026-08-29T00:59:00.000Z'),
      }),
      '2',
    );

    const restored = ResultPublication.reconstruct(
      'event-1',
      'QUALIFICATION',
      repository.findByEvent('event-1', 'QUALIFICATION'),
    );

    expect(restored.stateAt(new Date('2026-08-29T01:10:00.000Z')).status).toBe('PROTEST_CLOSED');
  });

  it('rejects duplicate protest records at the database boundary', () => {
    const repository = setup();
    const preliminary = ResultPublication.empty('event-1', 'QUALIFICATION').publishPreliminary({
      snapshotRevision: REVISION,
      postedAt: new Date('2026-08-29T01:00:00.000Z'),
      protestWindowMs: 600_000,
      officialName: 'RTS Officer',
    });
    repository.append(preliminary, '0');
    const first = createProtestRegisteredEntry({
      eventId: 'event-1',
      resultScope: 'QUALIFICATION',
      preliminaryId: preliminary.id,
      protestReference: 'P-001',
      registeredAt: new Date('2026-08-29T01:04:00.000Z'),
    });
    const duplicate = createProtestRegisteredEntry({
      eventId: 'event-1',
      resultScope: 'QUALIFICATION',
      preliminaryId: preliminary.id,
      protestReference: 'P-001',
      registeredAt: new Date('2026-08-29T01:05:00.000Z'),
    });
    repository.append(first, '1');

    expect(() => repository.append(duplicate, '2')).toThrow('UNIQUE constraint failed');
  });
});
