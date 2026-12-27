import { describe, expect, it, vi } from 'vitest';
import { ISSF_2026_RFPM } from '@sasakiuri/saika-rules';

import { ChampionshipId } from '@/main/modules/championship/domain/ChampionshipId';
import { Event } from '@/main/modules/championship/domain/Event';
import { EventId } from '@/main/modules/championship/domain/EventId';
import { EventType } from '@/main/modules/championship/domain/EventType';
import { Participant, ParticipantId } from '@/main/modules/championship';
import { Round } from '@/main/modules/lane-control';
import type {
  IQualificationMalfunctionRepository,
  QualificationMalfunctionCase,
} from '@/main/modules/qualification-malfunctions';
import { qualificationMalfunctionsModule } from '@/main/modules/qualification-malfunctions/qualificationMalfunctions.module';
import type { AnyDomainEvent } from '@/main/shared-infra/events/EventBus';
import { CompetitionTypeRegistry, competitionTypeFromRulePack } from '@/shared/competitionTypes';
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

import { InMemoryLaneControlRepository } from '../../../../helpers/InMemoryLaneControlRepository';

const championshipId = '11111111-1111-4111-8111-111111111111';
const competitionId = '22222222-2222-4222-8222-222222222222';
const eventId = '33333333-3333-4333-8333-333333333333';
const participantId = '44444444-4444-4444-8444-444444444444';
const laneId = '55555555-5555-4555-8555-555555555555';
const signalId = '66666666-6666-4666-8666-666666666666';
const sessionId = '77777777-7777-4777-8777-777777777777';

describe('qualificationMalfunctionsModule', () => {
  it('opens a case from a Lane declaration against the Lane state MQTT reports', async () => {
    const { create, observe } = registerModule();
    observe(controlSnapshot());
    const request = {
      competitionId,
      eventId,
      participantId,
      laneId,
      laneChannel: 7,
      relayNumber: 1,
      reportSource: 'LANE_SIGNAL' as const,
      sourceSignalId: signalId,
      laneSessionId: sessionId,
      claimMode: 'CLAIM' as const,
      stageIndex: 1,
      seriesIndex: 0,
      recordedShots: 2,
      summary: 'Lane declared a firearm malfunction.',
      openedBy: 'RO A',
    };

    await expect(create(request)).resolves.toMatchObject({
      reportSource: 'LANE_SIGNAL',
      sourceSignalId: signalId,
      participantNameSnapshot: 'Athlete A',
      laneChannelSnapshot: 7,
    });
    await expect(create({ ...request, laneChannel: 8 })).rejects.toThrow(
      'Lane signal context does not match the live channel and relay',
    );

    const otherCompetition = controlSnapshot();
    otherCompetition.lanes[0]!.assignment!.competitionId = crypto.randomUUID();
    observe(otherCompetition);
    await expect(create(request)).rejects.toThrow(
      'Lane signal participant does not match the athlete assigned to the Lane',
    );

    const moved = controlSnapshot();
    moved.lanes[0]!.competitionState!.currentSeries.shotsRecorded = 3;
    observe(moved);
    await expect(create(request)).rejects.toThrow('Lane signal recorded-shot count does not match the live Lane state');
  });
});

function registerModule() {
  const registry = new CompetitionTypeRegistry();
  const definition = competitionTypeFromRulePack(ISSF_2026_RFPM);
  registry.register(definition);
  const event = Event.create(
    EventId.create(eventId),
    ChampionshipId.create(championshipId),
    '25m Rapid Fire Pistol',
    EventType.create('RFPM', registry),
    Round.create('Qualification'),
    0,
    definition.rulePackIdentity!,
  );
  const participant = Participant.create(
    ParticipantId.create(participantId),
    EventId.create(eventId),
    'Athlete A',
    'Club',
    null,
    0,
    'Athlete',
    { startNumber: '101' },
  );
  const listeners = new Map<string, (event: AnyDomainEvent) => void>();
  const handlers: Record<string, (input: unknown) => Promise<unknown>> = {};
  const deps = {
    eventBus: {
      on: (eventType: string, handler: (event: AnyDomainEvent) => void) => {
        listeners.set(eventType, handler);
        return () => listeners.delete(eventType);
      },
    },
    ipcRouter: {
      register: vi.fn((_contract: unknown, registered: typeof handlers) => Object.assign(handlers, registered)),
    },
    competitionTypeRegistry: registry,
    laneControlRepository: new InMemoryLaneControlRepository(),
    eventRepository: { findById: () => event },
    participantRepository: { findById: () => participant },
    qualificationMalfunctionRepository: new MemoryRepository(),
    malfunctionScoreSheetRepository: {},
  };
  qualificationMalfunctionsModule.register(deps as never);
  return {
    create: (input: unknown) => handlers.create!(input),
    observe: (snapshot: MqttControlSnapshotDto) =>
      listeners.get('MqttControlStateChanged')!({ type: 'MqttControlStateChanged', snapshot } as never),
  };
}

function controlSnapshot(): MqttControlSnapshotDto {
  return {
    connected: true,
    brokerUrl: 'mqtt://localhost:1883',
    activeCompetitionId: competitionId,
    lanes: [
      {
        laneId,
        laneAlias: 'Lane 7',
        firingPointNumber: 7,
        hardware: null,
        safetyState: null,
        rangeOfficerRequest: null,
        qualificationMalfunctionSignal: {
          schemaVersion: 1,
          laneId,
          status: 'ACTIVE',
          signalId,
          context: {
            competitionId,
            sessionId,
            participantId,
            participantName: 'Athlete A',
            startNumber: '101',
            phase: 'MATCH',
            stageIndex: 1,
            seriesIndex: 0,
            seriesShotLimit: 5,
            recordedShots: 2,
            timedTargetProgramId: 'RFP_MATCH_8',
            exposureIndex: null,
          },
          message: 'Possible firearm malfunction.',
          signalledAt: '2026-09-04T01:00:00.000Z',
          clearedAt: null,
          clearedBy: null,
          publishedAt: '2026-09-04T01:00:00.000Z',
        },
        timedTargetState: null,
        qualificationRecoveryState: null,
        competitionState: {
          competitionId,
          laneId,
          sessionId,
          phase: 'MATCH',
          currentStage: { index: 1, name: 'Stage 1', scored: true, totalSeries: 6 },
          currentSeries: { index: 0, shotsRecorded: 2, maxShots: 5 },
          publishedAt: '2026-09-04T01:00:00.000Z',
        },
        assignment: {
          competitionId,
          laneId,
          athlete: { startNumber: 101, id: participantId, name: 'Athlete A' },
          assignedAt: '2026-09-04T00:50:00.000Z',
          publishedAt: '2026-09-04T00:50:00.000Z',
        },
        score: null,
        lastRawShot: null,
        lastCompetitionShot: null,
        lastQualificationRecoveryShot: null,
        lastSeenAt: '2026-09-04T01:00:00.000Z',
      },
    ],
    competitions: [],
    lastCommand: null,
  };
}

class MemoryRepository implements IQualificationMalfunctionRepository {
  private readonly cases: QualificationMalfunctionCase[] = [];
  appendCase(value: QualificationMalfunctionCase): void {
    this.cases.push(value);
  }
  appendEntry(): void {}
  findCaseById(id: string) {
    return this.cases.find((value) => value.id === id) ?? null;
  }
  findCasesByCompetition(id: string) {
    return this.cases.filter((value) => value.competitionId === id);
  }
  findCasesByEvent(id: string) {
    return this.cases.filter((value) => value.eventId === id);
  }
  findCasesByEventAndParticipant(event: string, participant: string) {
    return this.cases.filter((value) => value.eventId === event && value.participantId === participant);
  }
  findEntries(caseIds: readonly string[]) {
    return new Map(caseIds.map((id) => [id, []]));
  }
  transaction<T>(work: () => T): T {
    return work();
  }
}
