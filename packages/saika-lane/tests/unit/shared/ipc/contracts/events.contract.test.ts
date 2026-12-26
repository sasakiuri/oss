// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { eventsContract } from '@/shared/ipc/contracts/events.contract';

describe('eventsContract', () => {
  it('has 21 events', () => {
    const eventKeys = Object.keys(eventsContract.events);
    expect(eventKeys).toHaveLength(21);
    expect(eventKeys).toContain('competitionStateUnavailable');
    expect(eventKeys).toContain('shotHistoryRevised');
  });

  it('requires a session ID and string shot IDs for a history revision', () => {
    const schema = eventsContract.events.shotHistoryRevised.schema;
    expect(schema.safeParse({ sessionId: 'session-1', shotIds: ['a', 'b'] }).success).toBe(true);
    expect(schema.safeParse({ sessionId: 'session-1', shotIds: [1] }).success).toBe(false);
    expect(schema.safeParse({ shotIds: ['a'] }).success).toBe(false);
  });

  it('all events have kind=event', () => {
    for (const evt of Object.values(eventsContract.events)) {
      expect(evt.kind).toBe('event');
    }
  });

  it('shotReceived schema accepts valid data', () => {
    const schema = eventsContract.events.shotReceived.schema;
    const result = schema.safeParse({});
    expect(result.success).toBe(true);
  });

  it('shotRecorded schema accepts valid data', () => {
    const schema = eventsContract.events.shotRecorded.schema;
    const result = schema.safeParse({
      sessionId: 'sess-1',
      shot: {
        id: 'shot-1',
        shotNumber: 1,
        x: 1.5,
        y: -2.0,
        score: 105,
        innerTen: false,
        timestamp: '2026-01-01T00:00:00Z',
        mode: 'MATCH',
        isRecorded: true,
      },
    });
    expect(result.success).toBe(true);
  });

  it('connectionStatusChanged schema accepts valid data', () => {
    const schema = eventsContract.events.connectionStatusChanged.schema;
    const result = schema.safeParse({
      connectionId: 'conn-1',
      status: 'connected',
      manufacturer: 'KOHTO',
      portPath: '/dev/ttyUSB0',
    });
    expect(result.success).toBe(true);
  });

  it('logMessage schema accepts valid data', () => {
    const schema = eventsContract.events.logMessage.schema;
    const result = schema.safeParse({
      entry: {
        id: 'log-1',
        timestamp: '2026-01-01T00:00:00Z',
        level: 'info',
        message: 'Connected',
        source: 'usb',
      },
    });
    expect(result.success).toBe(true);
  });

  it('competitionStateChanged schema accepts the state with a durable Lane interruption', () => {
    const result = eventsContract.events.competitionStateChanged.schema.safeParse({
      id: 'competition-1',
      sessionId: 'session-1',
      phase: 'ACTIVE',
      currentStageIndex: 1,
      currentSeriesIndex: 0,
      seriesShotCount: 0,
      timer: { remainingSeconds: 540, totalSeconds: 900, formattedRemaining: '09:00', isExpired: false },
      currentStageName: 'Match',
      scored: true,
      shotsPerSeries: 10,
      acc: 'DECIMAL',
      interruption: {
        interruptionId: '11111111-1111-4111-8111-111111111111',
        status: 'SIGHTING',
        remainingSeconds: 540,
        unlimitedSightingShots: true,
        restartHold: false,
      },
      athleteTargetControl: null,
      effectiveMode: 'SIGHTING',
    });
    expect(result.success).toBe(true);
  });

  it('fullscreenChanged schema accepts valid data', () => {
    const schema = eventsContract.events.fullscreenChanged.schema;
    const result = schema.safeParse({ isFullscreen: true });
    expect(result.success).toBe(true);
  });

  it('updateStateChanged schema accepts valid data', () => {
    const schema = eventsContract.events.updateStateChanged.schema;
    const result = schema.safeParse({
      status: 'downloaded',
      currentVersion: '0.2.1',
      targetVersion: '0.2.2',
      releaseName: 'Saika Lane 0.2.2',
      releaseDate: '2026-04-23T00:00:00.000Z',
      releaseNotes: 'Fixes and improvements',
      downloadPercent: 100,
      transferredBytes: 4096,
      totalBytes: 4096,
      bytesPerSecond: 1024,
      lastCheckedAt: '2026-04-23T00:00:00.000Z',
      errorMessage: null,
      canCheckForUpdates: false,
      canInstallUpdate: true,
    });
    expect(result.success).toBe(true);
  });
});
