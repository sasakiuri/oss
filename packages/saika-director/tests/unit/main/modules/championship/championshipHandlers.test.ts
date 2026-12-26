// SPDX-License-Identifier: Apache-2.0
import { ISSF_2026_AR60 } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  GetEventByIdToken,
  GetFiringPointAssignmentsByRelayToken,
} from '@/main/modules/championship/application/championshipQueries';
import { createResultStorage } from '@/main/composition/createResultStorage';
import { championshipModule } from '@/main/modules/championship/championship.module';
import { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { IpcRouter } from '@/main/shared-infra/ipc/IpcRouter';
import { CompetitionTypeRegistry, competitionTypeFromRulePack } from '@/shared/competitionTypes';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { BR60S_FINAL } from '@/shared/competitionTypes/definitions/BR60S_FINAL';
import { IssfStandardStrategy } from '@/shared/competitionTypes/strategies/IssfStandardStrategy';
import type { InferHandlers } from '@sasakiuri/saika-ipc';
import type { championshipContract } from '@/shared/ipc/contracts';

import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';
import { SqliteEventRepository } from '@/main/modules/championship/infra/SqliteEventRepository';
import { SqliteFiringPointAssignmentRepository } from '@/main/modules/championship/infra/SqliteFiringPointAssignmentRepository';
import { SqliteParticipantRepository } from '@/main/modules/championship/infra/SqliteParticipantRepository';

type Handlers = InferHandlers<typeof championshipContract>;

describe('championship module handlers on a migrated database', () => {
  let database: Database.Database;
  let handlers: Handlers;
  let queryBus: QueryBus;
  const AR60 = competitionTypeFromRulePack(ISSF_2026_AR60);

  beforeEach(() => {
    database = migratedDatabase();
    database.pragma('foreign_keys = ON');
    const registry = new CompetitionTypeRegistry();
    registry.registerStrategy(new IssfStandardStrategy());
    registry.register(BR60S);
    registry.register(BR60S_FINAL);
    registry.register(AR60);
    const ipcRouter = {
      register: (_contract: unknown, registered: Handlers) => {
        handlers = registered;
      },
    } as unknown as IpcRouter;
    queryBus = new QueryBus();
    championshipModule.register({
      eventResultRows: createResultStorage(database).eventResultRows,
      database,
      queryBus,
      ipcRouter,
      competitionTypeRegistry: registry,
      eventRepository: new SqliteEventRepository(database, registry),
      participantRepository: new SqliteParticipantRepository(database),
      firingPointAssignmentRepository: new SqliteFiringPointAssignmentRepository(database),
    });
  });

  afterEach(() => database.close());

  async function createChampionship() {
    return handlers.create({ name: 'Autumn Cup', date: '2026-10-01', venue: 'Range A' });
  }

  it('creates, lists, updates and deletes championships', async () => {
    const id = await createChampionship();
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await handlers.getAll()).toEqual({
      championships: [{ id, name: 'Autumn Cup', date: '2026-10-01', venue: 'Range A', createdAt: expect.any(String) }],
    });

    await handlers.update({ id, venue: 'Range B' });
    expect(await handlers.getDetail({ id })).toEqual({
      id,
      name: 'Autumn Cup',
      date: '2026-10-01',
      venue: 'Range B',
      createdAt: expect.any(String),
      events: [],
    });
    await expect(handlers.update({ id: 'missing', name: 'x' })).rejects.toThrow(
      new Error('Championship not found: missing'),
    );

    await handlers.delete({ id });
    expect(await handlers.getAll()).toEqual({ championships: [] });
    expect(await handlers.getDetail({ id })).toBeNull();
  });

  it('creates events in order with the round and Rule Pack identity of their competition type', async () => {
    const championshipId = await createChampionship();
    const qualification = await handlers.createEvent({ championshipId, name: 'Qualification', eventType: 'BR60S' });
    const final = await handlers.createEvent({ championshipId, name: 'Final', eventType: 'BR60S_FINAL' });
    const issf = await handlers.createEvent({ championshipId, name: 'Air Rifle', eventType: AR60.id });

    const detail = await handlers.getDetail({ id: championshipId });
    expect(detail?.events).toEqual([
      {
        id: qualification,
        name: 'Qualification',
        eventType: 'BR60S',
        round: 'Qualification',
        sortOrder: 0,
        rulePackIdentity: BR60S.rulePackIdentity ?? null,
      },
      {
        id: final,
        name: 'Final',
        eventType: 'BR60S_FINAL',
        round: 'Final',
        sortOrder: 1,
        rulePackIdentity: BR60S_FINAL.rulePackIdentity ?? null,
      },
      {
        id: issf,
        name: 'Air Rifle',
        eventType: AR60.id,
        round: 'Qualification',
        sortOrder: 2,
        rulePackIdentity: AR60.rulePackIdentity,
      },
    ]);
    await expect(queryBus.execute(GetEventByIdToken, { eventId: final })).resolves.toEqual({
      id: final,
      name: 'Final',
      eventType: 'BR60S_FINAL',
      round: 'Final',
      sortOrder: 1,
      rulePackIdentity: BR60S_FINAL.rulePackIdentity ?? null,
    });
    await expect(queryBus.execute(GetEventByIdToken, { eventId: 'missing' })).resolves.toBeNull();
  });

  it('appends after the last event when a middle event was deleted', async () => {
    const championshipId = await createChampionship();
    const add = (name: string) => handlers.createEvent({ championshipId, name, eventType: 'BR60S' });
    const first = await add('First');
    const middle = await add('Middle');
    const last = await add('Last');
    await handlers.deleteEvent({ id: middle });
    const added = await add('New');
    expect((await handlers.getDetail({ id: championshipId }))?.events).toMatchObject([
      { id: first, sortOrder: 0 },
      { id: last, sortOrder: 2 },
      { id: added, sortOrder: 3 },
    ]);
  });

  it('keeps the Rule Pack identity of a renamed event and takes the identity of a new competition type', async () => {
    const championshipId = await createChampionship();
    const eventId = await handlers.createEvent({ championshipId, name: 'Air Rifle', eventType: AR60.id });

    await handlers.updateEvent({ id: eventId, name: 'Air Rifle Men', eventType: AR60.id });
    expect((await handlers.getDetail({ id: championshipId }))?.events[0]).toMatchObject({
      name: 'Air Rifle Men',
      rulePackIdentity: AR60.rulePackIdentity,
    });
    await handlers.updateEvent({ id: eventId, name: 'Final', eventType: 'BR60S_FINAL' });
    expect((await handlers.getDetail({ id: championshipId }))?.events[0]).toMatchObject({
      name: 'Final',
      eventType: 'BR60S_FINAL',
      round: 'Final',
      rulePackIdentity: BR60S_FINAL.rulePackIdentity ?? null,
    });
    await expect(handlers.updateEvent({ id: 'missing', name: 'x', eventType: 'BR60S' })).rejects.toThrow(
      new Error('Event not found: missing'),
    );
  });

  it('reads participants and assignments and deletes an event with both', async () => {
    const championshipId = await createChampionship();
    const eventId = await handlers.createEvent({ championshipId, name: 'Qualification', eventType: 'BR60S' });
    const saved = await handlers.saveParticipants({
      eventId,
      participants: [
        { playerName: 'Aiko Sato', affiliation: 'Japan', familyName: 'Sato', startNumber: '101', gender: 'F' },
        { playerName: 'Mei Ito', affiliation: 'Japan' },
      ],
    });
    const [first, second] = saved.participants;
    await handlers.saveFiringPointAssignments({
      eventId,
      assignments: [
        { relayNumber: 1, firingPointNumber: 3, participantId: first!.id },
        { relayNumber: 1, firingPointNumber: 4, participantId: second!.id },
      ],
    });

    expect(await handlers.getParticipants({ eventId })).toEqual(saved);
    expect(saved.participants[0]).toMatchObject({
      playerName: 'Aiko Sato',
      familyName: 'Sato',
      sortOrder: 0,
      startNumber: '101',
      gender: 'F',
    });
    expect(saved.participants[1]).toMatchObject({ familyName: 'Mei Ito', sortOrder: 1 });
    expect(await handlers.getFiringPointAssignments({ eventId })).toEqual({
      assignments: [
        { id: expect.any(String), relayNumber: 1, firingPointNumber: 3, participantId: first!.id },
        { id: expect.any(String), relayNumber: 1, firingPointNumber: 4, participantId: second!.id },
      ],
    });

    await handlers.deleteEvent({ id: eventId });
    expect((await handlers.getDetail({ id: championshipId }))?.events).toEqual([]);
    expect(await handlers.getParticipants({ eventId })).toEqual({ participants: [] });
    expect(await handlers.getFiringPointAssignments({ eventId })).toEqual({ assignments: [] });
  });

  it('keeps the identifiers of unchanged allocations when the entry list is saved again', async () => {
    const championshipId = await createChampionship();
    const eventId = await handlers.createEvent({ championshipId, name: 'Dated entry list', eventType: 'BR60S' });
    const { participants } = await handlers.saveParticipants({
      eventId,
      participants: [
        { playerName: 'First', affiliation: 'A' },
        { playerName: 'Second', affiliation: 'B' },
      ],
    });
    const assignments = participants.map((person, i) => ({
      relayNumber: 1,
      firingPointNumber: i + 1,
      participantId: person.id,
    }));
    const original = await handlers.saveFiringPointAssignments({ eventId, assignments });
    expect(await handlers.saveFiringPointAssignments({ eventId, assignments })).toEqual(original);
    const revised = await handlers.saveFiringPointAssignments({
      eventId,
      assignments: [assignments[0]!, { ...assignments[1]!, firingPointNumber: 3 }],
    });
    expect(revised.assignments[0]).toEqual(original.assignments[0]);
    expect(revised.assignments[1]!.id).not.toBe(original.assignments[1]!.id);
    expect(await handlers.getFiringPointAssignments({ eventId })).toEqual(revised);
  });

  it('retains omitted registration fields and clears only fields explicitly removed from the roster', async () => {
    const championshipId = await createChampionship();
    const eventId = await handlers.createEvent({ championshipId, name: 'Autumn event', eventType: 'BR60S' });
    const row = { playerName: 'Aiko Sato', affiliation: 'Japan' };
    const saved = await handlers.saveParticipants({
      eventId,
      participants: [
        {
          ...row,
          startNumber: '101',
          issfId: '123',
          nationCode: 'jpn',
          familyName: 'Sato',
          teamId: 'japan',
          teamName: 'Team Japan',
        },
      ],
    });
    const id = saved.participants[0]!.id;
    const edited = await handlers.saveParticipants({
      eventId,
      participants: [{ ...row, id, issfId: null, teamId: null }],
    });
    expect(edited.participants).toEqual([
      {
        ...saved.participants[0],
        startNumber: '101',
        nationCode: 'JPN',
        familyName: 'Sato',
        issfId: null,
        teamId: null,
        teamName: null,
      },
    ]);
    expect(await handlers.getParticipants({ eventId })).toEqual(edited);
  });

  it('lists the registered competition types', async () => {
    expect(await handlers.getCompetitionTypes()).toEqual({
      types: [BR60S, BR60S_FINAL, AR60].map((definition) => ({
        id: definition.id,
        name: definition.name,
        scoringPrecision: definition.scoring.precision,
        totalSeries: definition.resultFormat.totalSeries,
        rulePackId: definition.rulePackId ?? null,
      })),
    });
  });
  const existingParticipant = {
    id: 'participant-1',
    event_id: 'event-1',
    player_name: 'Existing Athlete',
    family_name: 'Athlete',
    affiliation: 'Test Team',
    logo_path: null,
    sort_order: 0,
  };

  const participantToDelete = {
    id: 'participant-2',
    event_id: 'event-1',
    player_name: 'Removed Athlete',
    family_name: 'Athlete',
    affiliation: 'Test Team',
    logo_path: null,
    sort_order: 1,
  };

  const existingEvent = {
    id: 'event-1',
    championship_id: 'championship-1',
    name: 'Qualification',
    event_type: 'BR60S',
    round: 'Qualification',
    sort_order: 0,
  };

  describe('existing event', () => {
    beforeEach(() => {
      seedChampionship(database, {
        id: existingEvent.championship_id,
        name: 'Autumn Cup',
        date: '2026-10-01',
        venue: 'Range A',
      });
      seedEvent(database, existingEvent);
    });

    const participants = async () => (await handlers.getParticipants({ eventId: existingEvent.id })).participants;
    const event = () => queryBus.execute(GetEventByIdToken, { eventId: existingEvent.id });

    describe('saveParticipants', () => {
      it('returns the persisted participant IDs in the command response', async () => {
        seedParticipant(database, existingParticipant);

        const response = await handlers.saveParticipants({
          eventId: 'event-1',
          participants: [
            {
              id: existingParticipant.id,
              playerName: 'Updated Athlete',
              affiliation: 'Updated Team',
            },
            {
              playerName: 'New Athlete',
              affiliation: 'New Team',
            },
          ],
        });

        expect(response.participants).toEqual([
          {
            id: existingParticipant.id,
            playerName: 'Updated Athlete',
            familyName: existingParticipant.family_name,
            affiliation: 'Updated Team',
            logoPath: null,
            sortOrder: 0,
            startNumber: null,
            issfId: null,
            nationCode: null,
            gender: 'UNSPECIFIED',
            entryStatus: 'COMPETING',
            teamId: null,
            teamName: null,
          },
          {
            id: expect.any(String),
            playerName: 'New Athlete',
            familyName: 'New Athlete',
            affiliation: 'New Team',
            logoPath: null,
            sortOrder: 1,
            startNumber: null,
            issfId: null,
            nationCode: null,
            gender: 'UNSPECIFIED',
            entryStatus: 'COMPETING',
            teamId: null,
            teamName: null,
          },
        ]);
      });

      it('preserves an existing logo when an edit omits logoPath', async () => {
        const participantWithLogo = {
          ...existingParticipant,
          logo_path: '/logos/existing-athlete.png',
        };
        seedParticipant(database, participantWithLogo);

        const response = await handlers.saveParticipants({
          eventId: 'event-1',
          participants: [
            {
              id: participantWithLogo.id,
              playerName: 'Renamed Athlete',
              affiliation: participantWithLogo.affiliation,
            },
          ],
        });

        expect(response.participants[0]?.logoPath).toBe(participantWithLogo.logo_path);
        expect((await participants())[0]?.logoPath).toBe(participantWithLogo.logo_path);
      });

      it('rejects an existing participant ID from another event', async () => {
        seedParticipant(database, existingParticipant);
        const before = await participants();

        await expect(
          handlers.saveParticipants({
            eventId: 'event-2',
            participants: [
              {
                id: existingParticipant.id,
                playerName: 'Moved Athlete',
                affiliation: 'Other Team',
              },
            ],
          }),
        ).rejects.toThrow(/does not belong to event/);

        expect(await participants()).toEqual(before);
      });

      it('rejects duplicate participant IDs in one save request', async () => {
        seedParticipant(database, existingParticipant);
        const before = await participants();

        await expect(
          handlers.saveParticipants({
            eventId: 'event-1',
            participants: [
              { id: existingParticipant.id, playerName: 'First Entry', affiliation: 'Test Team' },
              { id: existingParticipant.id, playerName: 'Second Entry', affiliation: 'Test Team' },
            ],
          }),
        ).rejects.toThrow(/duplicate participant ID/);

        expect(await participants()).toEqual(before);
      });

      it('rejects an omitted participant unless the deletion list matches exactly', async () => {
        seedParticipant(database, existingParticipant);
        seedParticipant(database, participantToDelete);
        const before = await participants();

        await expect(
          handlers.saveParticipants({
            eventId: 'event-1',
            participants: [
              {
                id: existingParticipant.id,
                playerName: existingParticipant.player_name,
                affiliation: existingParticipant.affiliation,
              },
            ],
          }),
        ).rejects.toThrow(/deletion list does not match/);

        expect(await participants()).toEqual(before);
      });

      it('deletes an omitted participant when the deletion list matches exactly', async () => {
        seedParticipant(database, existingParticipant);
        seedParticipant(database, participantToDelete);
        const before = await participants();

        const response = await handlers.saveParticipants({
          eventId: 'event-1',
          participants: [
            {
              id: existingParticipant.id,
              playerName: existingParticipant.player_name,
              affiliation: existingParticipant.affiliation,
            },
          ],
          participantIdsToDelete: [participantToDelete.id],
        });

        expect(response.participants).toHaveLength(1);
        expect(await participants()).toEqual([before[0]]);
      });
    });

    describe('updateEvent', () => {
      function storeResult(kind: 'qualification' | 'final' | 'mixed team final') {
        seedParticipant(database, existingParticipant);
        switch (kind) {
          case 'qualification':
            database
              .prepare(
                `INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail)
        VALUES ('result', 'event-1', 'participant-1', 'Existing Athlete', 1, 10, '[10]')`,
              )
              .run();
            break;
          case 'final':
            database
              .prepare(
                `INSERT INTO final_results
        (id, event_id, participant_id, player_name, affiliation, firing_point_number, stage1_shots, stage1_total, stage2_shots, stage2_total, total_score, final_rank)
        VALUES ('result', 'event-1', 'participant-1', 'Existing Athlete', 'Test Team', 1, '[10]', 10, '[]', 0, 10, 1)`,
              )
              .run();
            break;
          case 'mixed team final':
            database
              .prepare(
                `INSERT INTO mixed_team_final_results
        (id, event_id, source_competition_id, team_id, team_name, nation_code, member_results_json, stage1_total, stage2_total, total_score, final_rank, remarks, created_at)
        VALUES ('result', 'event-1', 'source', 'team', 'Test Team', 'JPN', '[]', 10, 0, 10, 1, '', datetime('now'))`,
              )
              .run();
            break;
        }
      }

      it('rolls back an omitted participant deletion if a filed entry status cannot change', async () => {
        storeResult('qualification');
        seedParticipant(database, participantToDelete);
        const before = await participants();
        await expect(
          handlers.saveParticipants({
            eventId: existingEvent.id,
            participantIdsToDelete: [participantToDelete.id],
            participants: [
              {
                id: existingParticipant.id,
                playerName: existingParticipant.player_name,
                affiliation: 'Other Team',
                entryStatus: 'DNS',
              },
            ],
          }),
        ).rejects.toThrow(/already has a filed entry status/);
        expect(await participants()).toEqual(before);
      });

      it('requires separate rule tests for an unregistered discipline and preserves the event', async () => {
        const before = await event();

        await expect(
          handlers.updateEvent({ id: existingEvent.id, name: 'New discipline', eventType: 'UNREGISTERED' }),
        ).rejects.toThrow(/separate tests of its input, scoring and adjudication rules/i);
        expect(await event()).toEqual(before);
      });

      it.each(['qualification', 'final', 'mixed team final'] as const)(
        'rejects a competition type change with saved %s results',
        async (kind) => {
          storeResult(kind);
          const before = await event();

          await expect(
            handlers.updateEvent({
              id: existingEvent.id,
              name: 'Changed event',
              eventType: 'BR60S_FINAL',
            }),
          ).rejects.toThrow(/Cannot change the type of an event with saved results/);

          expect(await event()).toEqual(before);
        },
      );

      it('still permits a name change when results have been stored', async () => {
        storeResult('mixed team final');

        await handlers.updateEvent({
          id: existingEvent.id,
          name: 'Renamed qualification',
          eventType: existingEvent.event_type,
        });

        expect(await event()).toMatchObject({
          name: 'Renamed qualification',
          eventType: existingEvent.event_type,
          round: existingEvent.round,
        });
      });
    });

    describe('relay assignment query', () => {
      it('returns canonical participant identity with each firing-point assignment', async () => {
        seedParticipant(database, existingParticipant);
        await handlers.saveFiringPointAssignments({
          eventId: existingEvent.id,
          assignments: [{ relayNumber: 2, firingPointNumber: 3, participantId: existingParticipant.id }],
        });
        await expect(
          queryBus.execute(GetFiringPointAssignmentsByRelayToken, { eventId: 'event-1', relayNumber: 2 }),
        ).resolves.toEqual([
          {
            firingPointNumber: 3,
            participantId: existingParticipant.id,
            playerName: existingParticipant.player_name,
            familyName: existingParticipant.family_name,
            affiliation: existingParticipant.affiliation,
          },
        ]);
      });
    });

    describe('saveFiringPointAssignments', () => {
      it('rejects assigning one participant to multiple relays', async () => {
        seedParticipant(database, existingParticipant);
        seedParticipant(database, participantToDelete);

        await expect(
          handlers.saveFiringPointAssignments({
            eventId: 'event-1',
            assignments: [
              { relayNumber: 1, firingPointNumber: 1, participantId: 'participant-1' },
              { relayNumber: 2, firingPointNumber: 1, participantId: 'participant-1' },
            ],
          }),
        ).rejects.toThrow(/Participant participant-1 is assigned more than once/);
      });

      it('rejects assigning one firing point more than once', async () => {
        seedParticipant(database, existingParticipant);
        seedParticipant(database, participantToDelete);

        await expect(
          handlers.saveFiringPointAssignments({
            eventId: 'event-1',
            assignments: [
              { relayNumber: 1, firingPointNumber: 1, participantId: 'participant-1' },
              { relayNumber: 1, firingPointNumber: 1, participantId: 'participant-2' },
            ],
          }),
        ).rejects.toThrow(/Relay 1 firing point 1 is assigned more than once/);
      });
    });
  });
});
