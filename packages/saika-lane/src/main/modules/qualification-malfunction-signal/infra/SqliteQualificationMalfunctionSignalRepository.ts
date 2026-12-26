// SPDX-License-Identifier: Apache-2.0

import type Database from 'better-sqlite3';

import {
  fromLaneSignalContextColumns,
  toLaneSignalContextColumns,
  type ILaneSignalRepository,
  type LaneSignalContextColumns,
} from '@/main/modules/lane-signal';

import { QualificationMalfunctionSignalState } from '../domain/QualificationMalfunctionSignalState';

interface Row extends LaneSignalContextColumns {
  signal_id: string;
  event_type: 'SIGNALLED' | 'CLEARED';
  message: string | null;
  signalled_at: string;
  occurred_at: string;
  cleared_by: string | null;
}

export class SqliteQualificationMalfunctionSignalRepository implements ILaneSignalRepository<QualificationMalfunctionSignalState> {
  constructor(private readonly database: Database.Database) {}

  getCurrent(): QualificationMalfunctionSignalState | null {
    const row = this.database
      .prepare('SELECT * FROM qualification_malfunction_signal_events ORDER BY recorded_at DESC, rowid DESC LIMIT 1')
      .get() as Row | undefined;
    if (!row) return null;

    return QualificationMalfunctionSignalState.create({
      signalId: row.signal_id,
      status: row.event_type === 'SIGNALLED' ? 'ACTIVE' : 'CLEARED',
      context: fromLaneSignalContextColumns(row),
      message: row.message,
      signalledAt: new Date(row.signalled_at),
      ...(row.event_type === 'CLEARED' ? { clearedAt: new Date(row.occurred_at), clearedBy: row.cleared_by } : {}),
    });
  }

  appendActive(state: QualificationMalfunctionSignalState): void {
    this.insert(state, 'SIGNALLED', state.signalledAt, null);
  }

  appendCleared(state: QualificationMalfunctionSignalState): void {
    if (!state.clearedAt || !state.clearedBy) throw new Error('Clearance evidence is incomplete');
    this.insert(state, 'CLEARED', state.clearedAt, state.clearedBy);
  }

  private insert(
    state: QualificationMalfunctionSignalState,
    eventType: 'SIGNALLED' | 'CLEARED',
    occurredAt: Date,
    clearedBy: string | null,
  ): void {
    this.database
      .prepare(
        `INSERT INTO qualification_malfunction_signal_events (
          id, signal_id, event_type, competition_id, session_id,
          participant_id, participant_name, start_number, phase,
          stage_index, series_index, series_shot_limit, recorded_shots,
          timed_target_program_id, exposure_index, message, signalled_at,
          occurred_at, cleared_by, recorded_at
        ) VALUES (
          @id, @signal_id, @event_type, @competition_id, @session_id,
          @participant_id, @participant_name, @start_number, @phase,
          @stage_index, @series_index, @series_shot_limit, @recorded_shots,
          @timed_target_program_id, @exposure_index, @message, @signalled_at,
          @occurred_at, @cleared_by, @recorded_at
        )`,
      )
      .run({
        id: crypto.randomUUID(),
        signal_id: state.signalId,
        event_type: eventType,
        ...toLaneSignalContextColumns(state.context),
        message: state.message,
        signalled_at: state.signalledAt.toISOString(),
        occurred_at: occurredAt.toISOString(),
        cleared_by: clearedBy,
        recorded_at: new Date().toISOString(),
      });
  }
}
