import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { appointCertifiers, CHAMPIONSHIP_ID, resultsBookFixture } from './resultsBookFixture';

describe('ChampionshipOfficials', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  function setup(...args: Parameters<typeof resultsBookFixture>) {
    const fixture = resultsBookFixture(...args);
    database = fixture.database;
    return fixture;
  }

  it('refuses a second active appointment in a role and revoking an appointment that is not active', async () => {
    const { service } = setup();
    const delegate = (await appointCertifiers(service)).officials.find(
      (official) => official.role === 'TECHNICAL_DELEGATE',
    )!;
    const appointment = {
      championshipId: CHAMPIONSHIP_ID,
      role: 'TECHNICAL_DELEGATE' as const,
      officialName: ' TD A ',
      statement: 'Second appointment list',
      recordedBy: 'Organizing Committee',
    };
    await expect(service.appointOfficial(appointment)).rejects.toThrow(
      'This official already has an active appointment in that role',
    );
    await expect(service.appointOfficial({ ...appointment, officialName: ' ' })).rejects.toThrow(
      'officialName is required',
    );
    const revocation = {
      championshipId: CHAMPIONSHIP_ID,
      appointmentId: delegate.appointmentId,
      statement: 'Reassigned',
      recordedBy: 'Organizing Committee',
    };
    expect((await service.revokeOfficial(revocation)).officials.map((official) => official.role)).toEqual([
      'RTS_JURY_CHAIR',
    ]);
    await expect(service.revokeOfficial(revocation)).rejects.toThrow('The selected official appointment is not active');
    await expect(service.appointOfficial({ ...appointment, officialName: 'TD A', statement: ' ' })).rejects.toThrow(
      'statement is required',
    );
    expect((await service.appointOfficial({ ...appointment, officialName: 'TD A' })).officials).toMatchObject([
      { role: 'RTS_JURY_CHAIR', officialName: 'RTS Chair A' },
      { role: 'TECHNICAL_DELEGATE', officialName: 'TD A', organization: null, officialActorId: null },
    ]);
  });
});
