// SPDX-License-Identifier: Apache-2.0

import type Database from 'better-sqlite3';

import {
  fromLaneSignalContextColumns,
  toLaneSignalContextColumns,
  type ILaneSignalRepository,
  type LaneSignalContextColumns,
} from '@/main/modules/lane-signal';

import { EstComplaintSignalState, type EstComplaintIssue } from '../domain/EstComplaintSignalState';

interface Row extends LaneSignalContextColumns {
  signal_id: string;
  event_type: 'SIGNALLED' | 'CLEARED';
  issue: EstComplaintIssue;
  last_shot_id: string | null;
  last_shot_number_in_series: number | null;
  last_shot_fired_at: string | null;
  last_shot_received_at: string | null;
  message: string | null;
  signalled_at: string;
  occurred_at: string;
  cleared_by: string | null;
}

export class SqliteEstComplaintSignalRepository implements ILaneSignalRepository<EstComplaintSignalState> {
  constructor(private readonly database: Database.Database) {}

  getCurrent(): EstComplaintSignalState | null {
    const row = this.database
      .prepare('SELECT * FROM est_complaint_signal_events ORDER BY recorded_at DESC, rowid DESC LIMIT 1')
      .get() as Row | undefined;
    if (!row) return null;

    return EstComplaintSignalState.create({
      signalId: row.signal_id,
      status: row.event_type === 'SIGNALLED' ? 'ACTIVE' : 'CLEARED',
      issue: row.issue,
      context: {
        ...fromLaneSignalContextColumns(row),
        lastShot: row.last_shot_id
          ? {
              shotId: row.last_shot_id,
              shotNumberInSeries: row.last_shot_number_in_series!,
              firedAt: row.last_shot_fired_at!,
              receivedAt: row.last_shot_received_at!,
            }
          : null,
      },
      message: row.message,
      signalledAt: new Date(row.signalled_at),
      ...(row.event_type === 'CLEARED' ? { clearedAt: new Date(row.occurred_at), clearedBy: row.cleared_by } : {}),
    });
  }

  appendActive(state: EstComplaintSignalState): void {
    this.insert(state, 'SIGNALLED', state.signalledAt, null);
  }

  appendCleared(state: EstComplaintSignalState): void {
    if (!state.clearedAt || !state.clearedBy) throw new Error('Clearance evidence is incomplete');
    this.insert(state, 'CLEARED', state.clearedAt, state.clearedBy);
  }

  private insert(
    state: EstComplaintSignalState,
    eventType: 'SIGNALLED' | 'CLEARED',
    occurredAt: Date,
    clearedBy: string | null,
  ): void {
    const lastShot = state.context.lastShot;
    this.database
      .prepare(
        `INSERT INTO est_complaint_signal_events (
          id, signal_id, event_type, issue, competition_id, session_id,
          participant_id, participant_name, start_number, phase,
          stage_index, series_index, series_shot_limit, recorded_shots,
          timed_target_program_id, exposure_index,
          last_shot_id, last_shot_number_in_series, last_shot_fired_at,
          last_shot_received_at, message, signalled_at, occurred_at,
          cleared_by, recorded_at
        ) VALUES (
          @id, @signal_id, @event_type, @issue, @competition_id, @session_id,
          @participant_id, @participant_name, @start_number, @phase,
          @stage_index, @series_index, @series_shot_limit, @recorded_shots,
          @timed_target_program_id, @exposure_index,
          @last_shot_id, @last_shot_number_in_series, @last_shot_fired_at,
          @last_shot_received_at, @message, @signalled_at, @occurred_at,
          @cleared_by, @recorded_at
        )`,
      )
      .run({
        id: crypto.randomUUID(),
        signal_id: state.signalId,
        event_type: eventType,
        issue: state.issue,
        ...toLaneSignalContextColumns(state.context),
        last_shot_id: lastShot?.shotId ?? null,
        last_shot_number_in_series: lastShot?.shotNumberInSeries ?? null,
        last_shot_fired_at: lastShot?.firedAt ?? null,
        last_shot_received_at: lastShot?.receivedAt ?? null,
        message: state.message,
        signalled_at: state.signalledAt.toISOString(),
        occurred_at: occurredAt.toISOString(),
        cleared_by: clearedBy,
        recorded_at: new Date().toISOString(),
      });
  }
}
