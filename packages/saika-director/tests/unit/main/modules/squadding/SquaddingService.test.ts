import { defineRulePack, ISSF_2026_ARMIX30 } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ISquaddingRepository, SquaddingDrawEntryRecord } from '@/main/modules/squadding';
import { SquaddingService } from '@/main/modules/squadding/application/SquaddingService';
import { IssfSquaddingPolicy } from '@/main/modules/squadding/domain/SquaddingPolicy';
import { SqliteSquaddingRepository } from '@/main/modules/squadding/infra/SqliteSquaddingRepository';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes/CompetitionTypeRegistry';
import { BP60 } from '@/shared/competitionTypes/definitions/BP60';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { competitionTypeFromRulePack } from '@/shared/competitionTypes/fromRulePack';

import { championshipSources } from '../../../../helpers/championshipSources';
import { migratedDatabase } from '../../../../helpers/database';

const CHAMPIONSHIP_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const PARTICIPANTS = [
  ['33333333-3333-4333-8333-333333333333', 'JPN'],
  ['44444444-4444-4444-8444-444444444444', 'USA'],
  ['55555555-5555-4555-8555-555555555555', 'GER'],
  ['66666666-6666-4666-8666-666666666666', 'FRA'],
] as const;

describe('SquaddingService', () => {
  let database: Database.Database;
  let repository: SqliteSquaddingRepository;
  let registry: CompetitionTypeRegistry;

  beforeEach(() => {
    database = migratedDatabase();
    database.pragma('foreign_keys = ON');
    repository = new SqliteSquaddingRepository(database);
    registry = new CompetitionTypeRegistry();
    registry.register(BR60S);
    seedEvent(database);
  });

  afterEach(() => database.close());

  it('checks the national quota from the event definition before saving a Mixed Team draw', () => {
    const pack = structuredClone(ISSF_2026_ARMIX30);
    Object.assign(pack.capabilities.team!, { maximumTeamsPerNation: 1 });
    const definition = competitionTypeFromRulePack(defineRulePack(pack));
    registry.register(definition);
    database.prepare('UPDATE events SET event_type = ? WHERE id = ?').run(definition.id, EVENT_ID);
    const assign = database.prepare(
      "UPDATE participants SET nation_code = 'JPN', team_id = ?, gender = ? WHERE id = ?",
    );
    PARTICIPANTS.forEach(([id], index) => assign.run(index < 2 ? 'JPN-A' : 'JPN-B', index % 2 ? 'M' : 'F', id));

    const service = new SquaddingService(repository, championshipSources(database), registry);
    const input = { ...createInput(), competitionTypeId: definition.id, relayCount: 2 };
    const makeDraw = () => service.createDraw(input);
    expect(makeDraw).toThrow('Nation JPN has 2 Mixed Teams');
    expect(service.list(EVENT_ID)).toEqual([]);
    database.prepare("UPDATE participants SET nation_code = 'FRA' WHERE team_id = 'JPN-B'").run();
    expect(service.createDraw(input).assignments).toHaveLength(4);
  });

  it('records the draw and its ledger entries at the service clock time', () => {
    let now = new Date('2026-09-03T06:00:00.000Z');
    const service = new SquaddingService(
      repository,
      championshipSources(database),
      registry,
      new IssfSquaddingPolicy(),
      {
        now: () => now,
      },
    );
    const draw = service.createDraw(createInput());
    now = new Date('2026-09-03T06:20:00.000Z');
    const approved = service.approve({
      drawId: draw.id,
      officialName: 'Technical Delegate',
      statement: 'Range constraints reviewed',
    });

    expect(draw.createdAt).toBe('2026-09-03T06:00:00.000Z');
    expect(approved.approval?.recordedAt).toBe('2026-09-03T06:20:00.000Z');
  });

  it('keeps draw, Technical Delegate approval, and explicit assignment application separate', () => {
    const service = new SquaddingService(repository, championshipSources(database), registry);
    const draw = service.createDraw(createInput());

    expect(draw.approval).toBeNull();
    expect(draw.application).toBeNull();
    expect(readAssignments(database)).toEqual([]);

    const approved = service.approve({
      drawId: draw.id,
      officialName: 'Technical Delegate',
      statement: 'Range constraints reviewed',
    });
    expect(approved.approval?.officialName).toBe('Technical Delegate');
    expect(readAssignments(database)).toEqual([]);

    const applied = service.apply({
      drawId: draw.id,
      officialName: 'RTS Operator',
      statement: 'Approved draw applied to the start list',
    });
    expect(applied.application?.officialName).toBe('RTS Operator');
    expect(readAssignments(database).map((row) => row.firing_point_number)).toEqual([5, 6, 7, 8]);
    expect(new Set(readAssignments(database).map((row) => row.participant_id))).toEqual(
      new Set(PARTICIPANTS.map(([id]) => id)),
    );
    expect(() => database.prepare('UPDATE squadding_draws SET seed = ? WHERE id = ?').run('changed', draw.id)).toThrow(
      'append-only',
    );
  });

  it('compares every draw in the history with the same current roster', () => {
    const sources = championshipSources(database);
    const service = new SquaddingService(repository, sources, registry);
    expect(service.list(EVENT_ID)).toEqual([]);
    const first = service.createDraw(createInput());
    database.prepare('UPDATE participants SET nation_code = ? WHERE id = ?').run('CAN', PARTICIPANTS[0][0]);
    const next = service.createDraw({ ...createInput(), seed: 'new-draw' });
    const read = vi.spyOn(sources.participants, 'findByEventId');
    expect(service.list(EVENT_ID)).toEqual([next, { ...first, stale: true }]);
    expect(read).toHaveBeenCalledExactlyOnceWith(EVENT_ID);
    read.mockRestore();
    sources.participants.findByEventId = () => {
      throw new Error('roster unavailable');
    };
    expect(service.list(EVENT_ID).map((draw) => draw.stale)).toEqual([true, true]);
    expect(() =>
      service.approve({ drawId: next.id, officialName: 'Technical Delegate', statement: 'Checked the draw' }),
    ).toThrow('could not be verified');
    expect(repository.findById(next.id)?.entries).toEqual([]);
  });

  it('compares the competition type as well as the roster before approval and application', () => {
    registry.register(BP60);
    const sources = championshipSources(database);
    const service = new SquaddingService(repository, sources, registry);
    const requested = service.createDraw(createInput());
    const approved = service.createDraw({ ...createInput(), seed: 'second-draw' });
    const sign = { officialName: 'Technical Delegate', statement: 'Checked the draw' };
    service.approve({ ...sign, drawId: approved.id });
    database.prepare('UPDATE events SET event_type = ? WHERE id = ?').run(BP60.id, EVENT_ID);

    const latest = service.createDraw({ ...createInput(), competitionTypeId: BP60.id });
    const readEvent = vi.spyOn(sources.events, 'event');
    const history = service.list(EVENT_ID);
    expect(readEvent).toHaveBeenCalledExactlyOnceWith(EVENT_ID);
    expect(history).toHaveLength(3);
    for (const draw of history) expect(draw.stale).toBe(draw.id !== latest.id);
    expect(() => service.approve({ ...sign, drawId: requested.id })).toThrow('competition type changed');
    expect(() => service.apply({ ...sign, drawId: approved.id })).toThrow('competition type changed');
    expect(repository.findById(requested.id)?.entries).toEqual([]);
    expect(readAssignments(database)).toEqual([]);
    expect(service.approve({ ...sign, drawId: latest.id }).stale).toBe(false);
    expect(service.apply({ ...sign, drawId: latest.id }).application).not.toBeNull();
  });

  it('rejects approval after official entry data changes', () => {
    const service = new SquaddingService(repository, championshipSources(database), registry);
    const draw = service.createDraw(createInput());

    database.prepare('UPDATE participants SET nation_code = ? WHERE id = ?').run('CAN', PARTICIPANTS[0][0]);

    expect(() =>
      service.approve({
        drawId: draw.id,
        officialName: 'Technical Delegate',
        statement: 'Attempted approval after entry update',
      }),
    ).toThrow('participant entry data changed');
    expect(service.list(EVENT_ID)[0]?.stale).toBe(true);
  });

  it('rolls back assignment replacement when the application ledger cannot be appended', () => {
    insertAssignment(database, PARTICIPANTS[0][0], 99);
    const failingRepository: ISquaddingRepository = {
      appendDraw: (draw) => repository.appendDraw(draw),
      appendEntry: (entry: SquaddingDrawEntryRecord) => {
        if (entry.entryType === 'APPLIED') throw new Error('simulated ledger failure');
        repository.appendEntry(entry);
      },
      findByEvent: (eventId) => repository.findByEvent(eventId),
      findById: (id) => repository.findById(id),
      transaction: (operation) => repository.transaction(operation),
    };
    const service = new SquaddingService(failingRepository, championshipSources(database), registry);
    const draw = service.createDraw(createInput());
    service.approve({
      drawId: draw.id,
      officialName: 'Technical Delegate',
      statement: 'Range constraints reviewed',
    });

    expect(() =>
      service.apply({
        drawId: draw.id,
        officialName: 'RTS Operator',
        statement: 'Apply approved draw',
      }),
    ).toThrow('simulated ledger failure');

    expect(readAssignments(database)).toEqual([
      expect.objectContaining({ firing_point_number: 99, participant_id: PARTICIPANTS[0][0] }),
    ]);
    expect(service.list(EVENT_ID)[0]?.application).toBeNull();
  });
});

function createInput() {
  return {
    eventId: EVENT_ID,
    competitionTypeId: BR60S.id,
    seed: 'published-draw-seed',
    relayCount: 1,
    firstFiringPoint: 5,
    firingPointCount: 4,
    statusSectionPolicy: 'OFF' as const,
    createdBy: 'RTS Operator',
  };
}

function seedEvent(database: Database.Database): void {
  database
    .prepare('INSERT INTO championships (id, name, date, venue) VALUES (?, ?, ?, ?)')
    .run(CHAMPIONSHIP_ID, 'Test Championship', '2026-09-01', 'Test Range');
  database
    .prepare('INSERT INTO events (id, championship_id, name, event_type, round, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
    .run(EVENT_ID, CHAMPIONSHIP_ID, 'Qualification', BR60S.id, 'Qualification', 0);
  const insert = database.prepare(`INSERT INTO participants (
    id, event_id, player_name, family_name, affiliation, sort_order,
    nation_code, gender, entry_status
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  PARTICIPANTS.forEach(([id, nationCode], index) => {
    insert.run(
      id,
      EVENT_ID,
      `Athlete ${index + 1}`,
      `Athlete ${index + 1}`,
      nationCode,
      index,
      nationCode,
      'M',
      'COMPETING',
    );
  });
}

function insertAssignment(database: Database.Database, participantId: string, firingPointNumber: number): void {
  database
    .prepare(
      `INSERT INTO firing_point_assignments
       (id, event_id, relay_number, firing_point_number, participant_id)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run('77777777-7777-4777-8777-777777777777', EVENT_ID, 1, firingPointNumber, participantId);
}

function readAssignments(database: Database.Database): Array<{
  firing_point_number: number;
  participant_id: string;
}> {
  return database
    .prepare(
      'SELECT firing_point_number, participant_id FROM firing_point_assignments WHERE event_id = ? ORDER BY firing_point_number',
    )
    .all(EVENT_ID) as Array<{ firing_point_number: number; participant_id: string }>;
}
