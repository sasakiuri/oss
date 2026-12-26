// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { RoundConfig } from '@/main/modules/competition/domain/CompetitionTypeDefinition';
import { BR60S } from '@/main/modules/competition/domain/competitionTypes';
import { Timer } from '@/main/modules/competition/domain/Timer';
import { CompetitionRepositoryImpl } from '@/main/modules/competition/infra/CompetitionRepositoryImpl';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';

import { athleteCompetition, selectAthlete } from '../../../../helpers/athleteCompetition';
import { buildCompetitionState } from '../../../../helpers/factories';
import { createMockStorage } from '../../../../helpers/mockDependencies';

describe('CompetitionRepositoryImpl', () => {
  let storage: ILocalStorage;
  let repo: CompetitionRepositoryImpl;

  beforeEach(() => {
    storage = createMockStorage();
    repo = new CompetitionRepositoryImpl(storage);
  });

  it('round-trips an explicit athlete selection and defines absence as no Lane selection', async () => {
    const state = selectAthlete(athleteCompetition(), 'SIGHTING');
    await repo.save(state);
    expect((await repo.findActive())?.athleteTargetMode).toBe('SIGHTING');
    await repo.save(state.recordShotInSeries());
    expect((await repo.findActive())?.athleteTargetMode).toBeUndefined();
  });

  describe('save()', () => {
    it('stores the competition record with the same fields and key order', async () => {
      const config = { name: 'Qualification', stages: [] } as unknown as RoundConfig;
      const record = (athleteTargetMode?: 'MATCH' | null) => {
        const state = CompetitionState.reconstruct({
          id: 'comp-record',
          sessionId: 'session-record',
          config,
          phase: 'ACTIVE',
          currentStageIndex: 1,
          currentSeriesIndex: 2,
          seriesShotCount: 3,
          ...(athleteTargetMode === undefined ? {} : { athleteTargetMode }),
          timer: Timer.reconstruct(120, 900),
          startedAt: 1_797_000_000_000,
          finishedAt: null,
        });
        return repo.save(state).then(() => JSON.stringify(storage.get('competition:comp-record')));
      };
      const fields =
        '"phase":"ACTIVE","currentStageIndex":1,"currentSeriesIndex":2,"seriesShotCount":3,%MODE%"timerRemaining":120,"timerTotal":900,"startedAt":1797000000000,"finishedAt":null}';
      const prefix = '{"id":"comp-record","sessionId":"session-record","config":{"name":"Qualification","stages":[]},';

      expect(await record()).toBe(prefix + fields.replace('%MODE%', ''));
      expect(await record(null)).toBe(prefix + fields.replace('%MODE%', '"athleteTargetMode":null,'));
      expect(await record('MATCH')).toBe(prefix + fields.replace('%MODE%', '"athleteTargetMode":"MATCH",'));
      expect((await repo.findById('comp-record'))?.athleteTargetMode).toBe('MATCH');
    });

    it('keeps active B when a delayed finish for A is saved', async () => {
      const old = CompetitionState.create('old', 'old-session', BR60S.config);
      const active = CompetitionState.create('current-run', 'new-session', BR60S.config);
      await repo.save(old);
      await repo.save(active);
      await repo.save(old.finish());
      expect((await repo.findActive())?.id).toBe(active.id);
    });
    it('can save a CompetitionState', async () => {
      const state = buildCompetitionState();
      await repo.save(state);

      // CREATED state (non-FINISHED) → batch write with setMany
      expect(storage.setMany).toHaveBeenCalledTimes(1);
    });

    it('ACTIVE state sets data and active key together via setMany', async () => {
      const state = buildCompetitionState().startStage();
      await repo.save(state);

      // one write with setMany (data + active key)
      expect(storage.setMany).toHaveBeenCalledTimes(1);
      const entries = vi.mocked(storage.setMany).mock.calls[0]![0];
      expect(entries).toHaveProperty('competition:comp-1');
      expect(entries).toHaveProperty('competition:active', 'comp-1');
    });

    it('FINISHED state retains its session link and deletes the active key', async () => {
      const created = buildCompetitionState();
      await repo.save(created);
      const state = created.finish();
      await repo.save(state);

      expect(await repo.findById('comp-1')).toEqual(state);
      expect(storage.get('vista-session-links:comp-1')).toEqual([{ sessionId: 'session-1', stage: 0 }]);
      expect(storage.delete).toHaveBeenCalledWith('competition:active');
    });

    it('does not migrate the preceding run when its first update starts a new session at the same stage', async () => {
      const previous = buildCompetitionState().startStage().endStage();
      await repo.save(previous);
      storage.delete('vista-session-links:comp-1');

      await repo.save(previous.withSessionId('session-2').rewindToStage(0));

      expect(storage.get('vista-session-links:comp-1')).toEqual([{ sessionId: 'session-2', stage: 0 }]);
    });
  });

  describe('findById()', () => {
    it('can restore a saved CompetitionState', async () => {
      const original = buildCompetitionState().startStage();
      await repo.save(original);

      const found = await repo.findById('comp-1');
      expect(found).not.toBeNull();
      expect(found!.id).toBe('comp-1');
      expect(found!.sessionId).toBe('session-1');
      expect(found!.phase).toBe('ACTIVE');
      expect(found!.timer.remainingSeconds).toBe(600);
    });

    it('returns null for non-existent ID', async () => {
      const found = await repo.findById('nonexistent');
      expect(found).toBeNull();
    });
  });

  describe('findBySessionId()', () => {
    it('can search by session ID', async () => {
      const state = buildCompetitionState();
      await repo.save(state);

      const found = await repo.findBySessionId('session-1');
      expect(found).not.toBeNull();
      expect(found!.id).toBe('comp-1');
    });

    it('returns null for non-existent session ID', async () => {
      const found = await repo.findBySessionId('nonexistent');
      expect(found).toBeNull();
    });
  });

  describe('findActive()', () => {
    it('can retrieve the active competition', async () => {
      const state = buildCompetitionState().startStage();
      await repo.save(state);

      const found = await repo.findActive();
      expect(found).not.toBeNull();
      expect(found!.id).toBe('comp-1');
    });

    it('returns null when no active competition exists', async () => {
      const found = await repo.findActive();
      expect(found).toBeNull();
    });
  });

  describe('delete()', () => {
    it('can delete a competition', async () => {
      const state = buildCompetitionState().startStage();
      await repo.save(state);

      await repo.delete('comp-1');

      const found = await repo.findById('comp-1');
      expect(found).toBeNull();
    });

    it('active key is also deleted', async () => {
      const state = buildCompetitionState().startStage();
      await repo.save(state);

      await repo.delete('comp-1');

      const active = await repo.findActive();
      expect(active).toBeNull();
    });
  });

  describe('catalog', () => {
    it('lists stored competition ids in storage order without the active pointer', async () => {
      storage.set('vista.enabled', true);
      await repo.save(CompetitionState.create('first', 'first-session', BR60S.config));
      await repo.save(CompetitionState.create('second', 'second-session', BR60S.config).finish());

      expect(repo.listIds()).toEqual(['first', 'second']);
    });

    it('returns the active id only while its record is stored', async () => {
      expect(repo.activeId()).toBeNull();
      await repo.save(CompetitionState.create('live', 'live-session', BR60S.config));
      expect(repo.activeId()).toBe('live');
      storage.delete('competition:live');
      expect(repo.activeId()).toBeNull();
    });

    it('returns the recorded stage sessions under the existing Vista key', async () => {
      expect(repo.sessionLinks('live')).toBeNull();
      await repo.save(CompetitionState.create('live', 'live-session', BR60S.config));

      expect(repo.sessionLinks('live')).toEqual([{ sessionId: 'live-session', stage: 0 }]);
      expect(storage.get('vista-session-links:live')).toEqual([{ sessionId: 'live-session', stage: 0 }]);
    });
  });

  describe('serialize / deserialize', () => {
    it('timer state is correctly saved and restored', async () => {
      let state = buildCompetitionState().startStage();
      state = state.tickTimerBy(120); // 2 minutes elapsed
      await repo.save(state);

      const found = await repo.findById('comp-1');
      expect(found!.timer.remainingSeconds).toBe(480); // 600 - 120
      expect(found!.timer.totalSeconds).toBe(600);
    });

    it('stage and series information is correctly saved and restored', async () => {
      let state = buildCompetitionState();
      state = state.startStage().expireTimer();
      state = state.advanceToNextStage(); // match stage
      state = state.startNextSeries();
      state = state.recordShotInSeries();
      await repo.save(state);

      const found = await repo.findById('comp-1');
      expect(found!.currentStageIndex).toBe(1);
      expect(found!.currentSeriesIndex).toBe(0);
      expect(found!.seriesShotCount).toBe(1);
    });
  });
});
