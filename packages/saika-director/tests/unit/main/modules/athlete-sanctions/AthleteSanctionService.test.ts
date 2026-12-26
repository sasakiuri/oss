// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AthleteSanctionService } from '@/main/modules/athlete-sanctions';
import { AthleteSanctionParticipantEligibilityReader } from '@/main/modules/athlete-sanctions/infra/AthleteSanctionParticipantEligibilityReader';
import { AthleteSanctionResultClassificationSource } from '@/main/modules/athlete-sanctions/infra/AthleteSanctionResultClassificationSource';
import { ChampionshipAthleteEntryReferenceSource } from '@/main/modules/athlete-sanctions/infra/ChampionshipAthleteEntryReferenceSource';
import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import { SqliteAthleteSanctionRepository } from '@/main/modules/athlete-sanctions/infra/SqliteAthleteSanctionRepository';

import { allMigrations } from '@/main/infrastructure/database/migrations';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';

import { migratedDatabase } from '../../../../helpers/database';

const championshipId = '11111111-1111-4111-8111-111111111111';
const eventA = '22222222-2222-4222-8222-222222222222';
const eventB = '33333333-3333-4333-8333-333333333333';
const participantA = '44444444-4444-4444-8444-444444444444';
const participantB = '55555555-5555-4555-8555-555555555555';
const fixedNow = new Date('2026-09-04T01:00:00.000Z');

describe('AthleteSanctionService', () => {
  let database: Database.Database;
  let repository: SqliteAthleteSanctionRepository;
  let service: AthleteSanctionService;
  let projection: AthleteSanctionResultClassificationSource;
  let eligibility: AthleteSanctionParticipantEligibilityReader;

  beforeEach(() => {
    database = migratedDatabase();
    database.pragma('foreign_keys = ON');
    seedCompetition(database);
    repository = new SqliteAthleteSanctionRepository(database);
    const entries = new ChampionshipAthleteEntryReferenceSource(new SqliteChampionshipRecordReader(database));
    service = new AthleteSanctionService(repository, entries, () => fixedNow);
    projection = new AthleteSanctionResultClassificationSource(repository, entries);
    eligibility = new AthleteSanctionParticipantEligibilityReader(repository, entries);
  });

  afterEach(() => database.close());

  it('reads the championship entries by event order with their event and championship', () => {
    seedParticipant(database, '66666666-6666-4666-8666-666666666666', eventA, 'Athlete B', 1);
    const entry = (participantId: string, eventId: string, eventName: string, playerName: string) => ({
      participantId,
      eventId,
      eventName,
      championshipId,
      playerName,
      issfId: 'ISSF-001',
      entryStatus: 'COMPETING',
    });

    expect(service.getWorkspace(championshipId).participantEntries).toEqual([
      entry(participantA, eventA, '10m Air Rifle', 'Athlete A'),
      entry('66666666-6666-4666-8666-666666666666', eventA, '10m Air Rifle', 'Athlete B'),
      entry(participantB, eventB, '10m Air Rifle Mixed Team', 'Athlete A'),
    ]);
    expect(() => service.getWorkspace(crypto.randomUUID())).toThrow('not found');
  });

  it('lists the championship identities by display name for equipment registration', () => {
    for (const [displayName, participantId] of [
      ['Zed', participantA],
      ['Amy', participantB],
    ] as const) {
      service.createIdentity({
        championshipId,
        displayName,
        participantIds: [participantId],
        linkBasis: 'MANUAL',
        statement: 'Identity entered by hand',
        officialName: 'RTS A',
      });
    }
    expect(service.identities(championshipId).map((identity) => identity.displayName)).toEqual(['Amy', 'Zed']);
  });

  it('synchronizes one championship identity from matching ISSF IDs', () => {
    const result = service.synchronizeIssfIdentities({
      championshipId,
      statement: 'Official entries reconciled by ISSF ID',
      officialName: 'RTS A',
    });

    expect(result.identitiesCreated).toBe(1);
    expect(result.participantsLinked).toBe(2);
    expect(result.workspace.identities).toHaveLength(1);
    expect(result.workspace.activeLinks.map((link) => link.participantId).sort()).toEqual(
      [participantA, participantB].sort(),
    );

    const repeated = service.synchronizeIssfIdentities({
      championshipId,
      statement: 'Idempotent follow-up reconciliation',
      officialName: 'RTS A',
    });
    expect(repeated.identitiesCreated).toBe(0);
    expect(repeated.participantsLinked).toBe(0);
  });

  it('corrects a duplicate registration atomically and keeps the original link and event entry', () => {
    const identity = (participantId: string) =>
      service
        .createIdentity({
          championshipId,
          displayName: 'Athlete A',
          participantIds: [participantId],
          linkBasis: 'MANUAL',
          officialName: 'Desk clerk',
          statement: 'Received a separate registration.',
        })
        .activeLinks.find((link) => link.participantId === participantId)!;
    const kept = identity(participantA);
    const duplicate = identity(participantB);
    const saveResult =
      database.prepare(`INSERT INTO results(id,event_id,participant_id,player_name,relay_number,total_score,shots_detail)
      VALUES(?,?,?,'Athlete A',1,?,?)`);
    saveResult.run('original-a', eventA, participantA, 17, '[8, 9]');
    saveResult.run('original-b', eventB, participantB, 15, '[7, 8]');
    const results = () => database.prepare('SELECT * FROM results ORDER BY id').all();
    const originals = results();
    const before = service.getWorkspace(championshipId);
    const correction = {
      athleteIdentityId: kept.athleteIdentityId,
      participantId: participantB,
      correctsLinkId: duplicate.id,
      linkBasis: 'MANUAL' as const,
      officialName: 'Registrar B',
      statement: 'Both application receipts identify the same person.',
    };
    expect(() => service.linkParticipant({ ...correction, participantId: participantA })).toThrow('original link');
    expect(() => service.linkParticipant({ ...correction, athleteIdentityId: duplicate.athleteIdentityId })).toThrow(
      'different championship identity',
    );
    expect(() => service.linkParticipant({ ...correction, linkBasis: 'ISSF_ID' })).toThrow('ISSF ID');
    expect(service.getWorkspace(championshipId)).toEqual(before);
    database.exec(`CREATE TRIGGER fail_corrected_link BEFORE INSERT ON athlete_identity_link_entries
      WHEN NEW.entry_type='LINKED' BEGIN SELECT RAISE(ABORT,'simulated second write failure'); END`);
    expect(() => service.linkParticipant(correction)).toThrow('simulated second write failure');
    expect(service.getWorkspace(championshipId)).toEqual(before);
    database.exec('DROP TRIGGER fail_corrected_link');
    const after = service.linkParticipant(correction);
    expect(after.identities).toEqual(before.identities);
    expect(after.participantEntries).toEqual(before.participantEntries);
    expect(results()).toEqual(originals);
    expect(after.activeLinks).toHaveLength(2);
    expect(after.linkHistory).toHaveLength(4);
    expect(after.linkHistory).toContainEqual(duplicate);
    expect(after.activeLinks).toContainEqual(kept);
    expect(after.activeLinks).toContainEqual(expect.objectContaining(correction));
    expect(after.linkHistory).toContainEqual(
      expect.objectContaining({
        reversesLinkId: duplicate.id,
        athleteIdentityId: duplicate.athleteIdentityId,
        entryType: 'UNLINKED',
        statement: correction.statement,
        officialName: correction.officialName,
      }),
    );
    expect(service.linkParticipant(correction)).toEqual(after);
    expect(() => service.linkParticipant({ ...correction, statement: 'A different decision.' })).toThrow();
    expect(service.getWorkspace(championshipId)).toEqual(after);
  });

  it('can correct original links after upgrading a version 90 championship', () => {
    const previous = migratedDatabase(90);
    try {
      seedCompetition(previous);
      const recording = { officialName: 'Original clerk', statement: 'Paper registration' };
      for (const [id, person, entry, event] of [
        ['link-a', 'person-a', participantA, eventA],
        ['link-b', 'person-b', participantB, eventB],
      ]) {
        previous
          .prepare(
            `INSERT INTO athlete_identities (id,championship_id,display_name,created_by,creation_statement,created_at)
          VALUES (?,?,'Athlete A',?,?,?)`,
          )
          .run(person, championshipId, recording.officialName, recording.statement, fixedNow.toISOString());
        previous
          .prepare(
            `INSERT INTO athlete_identity_link_entries
          (id,athlete_identity_id,participant_id,event_id_snapshot,event_name_snapshot,player_name_snapshot,issf_id_snapshot,entry_type,link_basis,statement,official_name,recorded_at)
          SELECT ?,?,p.id,e.id,e.name,p.player_name,p.issf_id,'LINKED','MANUAL',?,?,? FROM participants p JOIN events e ON e.id=p.event_id WHERE p.id=? AND e.id=?`,
          )
          .run(id, person, recording.statement, recording.officialName, fixedNow.toISOString(), entry, event);
      }
      new MigrationRunner(previous).run(allMigrations);
      const upgraded = new AthleteSanctionService(
        new SqliteAthleteSanctionRepository(previous),
        new ChampionshipAthleteEntryReferenceSource(new SqliteChampionshipRecordReader(previous)),
      );
      const original = upgraded.getWorkspace(championshipId).linkHistory;
      expect(original.map((l) => l.correctsLinkId)).toEqual([null, null]);
      const corrected = upgraded.linkParticipant({
        participantId: participantB,
        athleteIdentityId: 'person-a',
        correctsLinkId: 'link-b',
        linkBasis: 'MANUAL',
        officialName: 'Registrar',
        statement: 'Duplicate person confirmed in both paper records.',
      });
      expect(corrected.linkHistory).toEqual(expect.arrayContaining([...original]));
      expect(corrected.activeLinks.find((l) => l.participantId === participantB)?.correctsLinkId).toBe('link-b');
    } finally {
      previous.close();
    }
  });

  it('projects DSQ to one event and DQB to every linked event until revoked', () => {
    const synchronized = service.synchronizeIssfIdentities({
      championshipId,
      statement: 'ISSF IDs reconciled',
      officialName: 'RTS A',
    });
    const identityId = synchronized.workspace.identities[0]!.id;

    let workspace = service.imposeSanction({
      athleteIdentityId: identityId,
      sourceEventId: eventA,
      classificationCode: 'DSQ',
      scope: 'EVENT',
      authorization: juryAuthorization,
      ruleReference: 'ISSF 6.12.6.1',
      publicRemark: 'DSQ — event rule violation',
    });
    expect(projection.findByEventId(eventA)[0]?.classificationCode).toBe('DSQ');
    expect(projection.findByEventId(eventB)).toEqual([]);

    workspace = service.imposeSanction({
      athleteIdentityId: identityId,
      sourceEventId: eventA,
      classificationCode: 'DQB',
      scope: 'CHAMPIONSHIP',
      authorization: juryAuthorization,
      ruleReference: 'ISSF 6.12.6.2',
      publicRemark: 'DQB — serious rule violation',
    });
    const assessment = eligibility.assess(participantA);
    const linkReads = vi.spyOn(repository, 'findLinkEntriesByChampionship');
    const decisionReads = vi.spyOn(repository, 'findDecisionsByChampionship');
    expect(eligibility.blockedForEvent(eventA, []).size).toBe(0);
    expect(linkReads).not.toHaveBeenCalled();
    expect(eligibility.blockedForEvent(eventA, [participantA, 'unlinked'])).toEqual(
      new Map([[participantA, assessment]]),
    );
    expect(linkReads).toHaveBeenCalledTimes(1);
    expect(decisionReads).toHaveBeenCalledTimes(1);
    expect(eligibility.blockedForEvent(eventA, ['unlinked']).size).toBe(0);
    expect(decisionReads).toHaveBeenCalledTimes(1);
    expect(eligibility.blockedForEvent(eventB, [participantB]).get(participantB)).toEqual(
      eligibility.assess(participantB),
    );
    expect(projection.findByEventId(eventA)[0]).toMatchObject({ classificationCode: 'DQB' });
    expect(projection.findByEventId(eventB)[0]).toMatchObject({
      participantId: participantB,
      classificationCode: 'DQB',
    });

    const dqb = workspace.activeSanctions.find((decision) => decision.classificationCode === 'DQB')!;
    service.revokeSanction({
      decisionId: dqb.id,
      authorization: juryAuthorization,
      ruleReference: 'ISSF Jury correction',
      reason: 'DQB decision revoked after review',
    });
    expect(eligibility.blockedForEvent(eventA, [participantA]).get(participantA)?.blockingCode).toBe('DSQ');
    expect(eligibility.blockedForEvent(eventB, [participantB]).size).toBe(0);
    expect(projection.findByEventId(eventA)[0]?.classificationCode).toBe('DSQ');
    expect(projection.findByEventId(eventB)).toEqual([]);
  });

  it('rejects a scope or authority combination that does not match the classification', () => {
    const workspace = service.synchronizeIssfIdentities({
      championshipId,
      statement: 'ISSF IDs reconciled',
      officialName: 'RTS A',
    }).workspace;

    expect(() =>
      service.imposeSanction({
        athleteIdentityId: workspace.identities[0]!.id,
        sourceEventId: eventA,
        classificationCode: 'DQB',
        scope: 'EVENT',
        authorization: juryAuthorization,
        ruleReference: 'ISSF 6.12.6.2',
        publicRemark: 'Invalid scope',
      }),
    ).toThrow('every event in the Championship');
  });

  it('blocks assignment and identity unlinking only while an applicable sanction is active', () => {
    let workspace = service.synchronizeIssfIdentities({
      championshipId,
      statement: 'ISSF IDs reconciled',
      officialName: 'RTS A',
    }).workspace;
    const identityId = workspace.identities[0]!.id;
    workspace = service.imposeSanction({
      athleteIdentityId: identityId,
      sourceEventId: eventA,
      classificationCode: 'DQB',
      scope: 'CHAMPIONSHIP',
      authorization: juryAuthorization,
      ruleReference: 'ISSF 6.12.6.2',
      publicRemark: 'DQB — serious rule violation',
    });

    const assessment = eligibility.assess(participantB);
    expect(assessment).toMatchObject({ participantId: participantB, eligible: false, blockingCode: 'DQB' });
    expect(assessment.decisionIds).toEqual([workspace.activeSanctions[0]!.id]);
    const link = workspace.activeLinks.find((candidate) => candidate.participantId === participantB)!;
    const thirdId = '66666666-6666-4666-8666-666666666666';
    seedParticipant(database, thirdId, eventA, 'Other registration');
    const separate = service.createIdentity({
      championshipId,
      displayName: 'Other registration',
      participantIds: [thirdId],
      linkBasis: 'MANUAL',
      officialName: 'Roster clerk',
      statement: 'Separate registration form.',
    });
    const target = separate.activeLinks.find((l) => l.participantId === thirdId)!;
    expect(() =>
      service.linkParticipant({
        participantId: participantB,
        athleteIdentityId: target.athleteIdentityId,
        correctsLinkId: link.id,
        linkBasis: 'MANUAL',
        officialName: 'Roster clerk',
        statement: 'Review requested.',
      }),
    ).toThrow('active sanction');
    expect(service.getWorkspace(championshipId)).toEqual(separate);

    expect(() =>
      service.unlinkParticipant({
        linkId: link.id,
        statement: 'Incorrect event entry link',
        officialName: 'RTS A',
      }),
    ).toThrow('active sanction cannot be unlinked');

    workspace = service.revokeSanction({
      decisionId: workspace.activeSanctions[0]!.id,
      authorization: juryAuthorization,
      ruleReference: 'ISSF Jury correction',
      reason: 'DQB decision revoked after review',
    });
    expect(eligibility.blockedForEvent(eventA, [participantA, thirdId]).size).toBe(0);
    expect(eligibility.blockedForEvent(eventB, [participantB]).size).toBe(0);
    expect(eligibility.assess(participantB).eligible).toBe(true);
    expect(() =>
      service.unlinkParticipant({
        linkId: link.id,
        statement: 'Incorrect event entry link',
        officialName: 'RTS A',
      }),
    ).not.toThrow();
    expect(workspace.activeSanctions).toEqual([]);
  });
});

const juryAuthorization = {
  basis: 'JURY_MAJORITY' as const,
  authorityReference: 'Jury minutes 17',
  officialName: 'Jury Member A',
  officialRole: 'JURY_MEMBER' as const,
  officialActorId: null,
  mode: 'MANUAL_ATTESTATION' as const,
};

function seedCompetition(database: Database.Database): void {
  database
    .prepare('INSERT INTO championships (id, name, date, venue) VALUES (?, ?, ?, ?)')
    .run(championshipId, 'ISSF Test', '2026-09-04', 'Test Range');
  database
    .prepare('INSERT INTO events (id, championship_id, name, event_type, round, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
    .run(eventA, championshipId, '10m Air Rifle', 'AR60', 'Qualification', 0);
  database
    .prepare('INSERT INTO events (id, championship_id, name, event_type, round, sort_order) VALUES (?, ?, ?, ?, ?, ?)')
    .run(eventB, championshipId, '10m Air Rifle Mixed Team', 'ARMIX', 'Qualification', 1);
  seedParticipant(database, participantA, eventA, 'Athlete A');
  seedParticipant(database, participantB, eventB, 'Athlete A');
}

function seedParticipant(database: Database.Database, id: string, eventId: string, name: string, sortOrder = 0): void {
  database
    .prepare(
      `INSERT INTO participants (
        id, event_id, player_name, affiliation, sort_order, issf_id, gender, entry_status
      ) VALUES (?, ?, ?, 'JPN', ?, 'ISSF-001', 'F', 'COMPETING')`,
    )
    .run(id, eventId, name, sortOrder);
}
