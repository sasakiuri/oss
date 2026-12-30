// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { directorVistaDefinition } from '@/main/modules/vista/application/directorVistaDefinition';
import { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import { BR60S } from '@/shared/competitionTypes/definitions/BR60S';
import { VISTA_EVENT_CODES } from '@sasakiuri/saika-protocol/Vista';

import {
  useDirectorVistaFixture,
  competitionId,
  control,
  fire,
  laneId,
  participantId,
  sessionId,
  shot,
} from '../../../../helpers/vista/directorVistaFixture';

// Director Vista source: definitions, exact output and history integrity.
describe('Director Vista source', () => {
  const vista = useDirectorVistaFixture();

  it('exports the eight exact standard definitions and rejects missing rule identities and custom rules', () => {
    const codes = ['BR60S', 'BP60', 'BR60S_FINAL', 'BP60_FINAL', 'AR60', 'AP60', 'AR60_FINAL', 'AP60_FINAL'];
    expect([...VISTA_EVENT_CODES].sort()).toEqual([...codes].sort());
    for (const code of codes) {
      const snapshot = control(vista.registry, code);
      const definition = directorVistaDefinition(snapshot.competitions[0]!, vista.registry);
      expect(definition.eventCode).toBe(code);
      expect(definition.stages[0]!.seriesShots).toEqual([]);
    }
    const air = control(vista.registry, 'AR60').competitions[0]!;
    delete air.definitionBinding;
    expect(() => directorVistaDefinition(air, vista.registry)).toThrow(/identity/);
    const custom = new CompetitionTypeRegistry();
    custom.register({ ...BR60S, name: 'Custom' });
    expect(() => directorVistaDefinition(control(vista.registry).competitions[0]!, custom)).toThrow(/Custom/);
  });

  it('pins the exact catalog and snapshot JSON, digests included, for a competition with fixed IDs', async () => {
    const ids = [
      [competitionId, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'],
      [laneId, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'],
      [sessionId, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'],
      [participantId, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'],
    ] as const;
    const withFixedIds = <T>(value: T): T =>
      JSON.parse(ids.reduce((json, [from, to]) => json.replaceAll(from, to), JSON.stringify(value))) as T;
    const [fixedCompetitionId, fixedLaneId, fixedSessionId] = ids.map(([, to]) => to);
    vista.source.observe(withFixedIds(control(vista.registry)));
    vista.journal.append({
      ...shot(),
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      shotId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      competitionId: fixedCompetitionId!,
      laneId: fixedLaneId!,
      sessionId: fixedSessionId!,
    });
    const fired = control(vista.registry);
    fire(fired);
    vista.source.observe(withFixedIds(fired));

    expect({
      catalog: vista.source.catalog(),
      snapshot: await vista.source.snapshot(`${fixedCompetitionId}:relay`),
    }).toMatchSnapshot();
  });

  it('provides complete deduplicated history and stable semantic revisions with anchored clocks', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    const observation = shot();
    vista.journal.append(observation);
    vista.journal.append({ ...observation, id: randomUUID(), isReplay: true });
    fire(snapshot);
    vista.source.observe(snapshot);
    const first = await vista.source.snapshot(`${competitionId}:relay`);
    expect(first.participants[0]).toMatchObject({
      id: participantId,
      total: 10.4,
      shotCount: 1,
      historyComplete: true,
    });
    expect(first.participants[0]!.shots).toHaveLength(1);
    expect(first.ranking).toMatchObject({ kind: 'live', state: 'DRAFT', rows: [{ rank: 1, total: 10.4 }] });
    vista.checkedAt += 10_000;
    const second = await vista.source.snapshot(`${competitionId}:relay`);
    expect(second.revision).toBe(first.revision);
    expect(second.capturedAt).toBeGreaterThan(first.capturedAt);
    expect(second.clock).toEqual(first.clock);
  });

  it('isolates repeated reads and checks replacement data even at the same revision', async () => {
    vista.source.observe(control(vista.registry));
    const subject = `${competitionId}:relay`;
    const first = await vista.source.snapshot(subject);
    expect(first.participants).toHaveLength(1);
    for (let i = 0; i < 4; i++) {
      const next = await vista.source.snapshot(subject);
      expect(next.revision).toBe(first.revision);
      expect(next.participants).toEqual(first.participants);
      next.participants.length = 0;
    }
    vista.db
      .prepare(
        "UPDATE vista_competition_sources SET snapshot_json = json_set(snapshot_json, '$.participants', 'invalid') WHERE id = ?",
      )
      .run(competitionId);
    await expect(vista.source.snapshot(subject)).rejects.toMatchObject({ name: 'ZodError' });
  });

  it('ignores stored key order but detects changes to nested ranking revisions', async () => {
    vista.source.observe(control(vista.registry));
    const subject = `${competitionId}:relay`;
    const first = await vista.source.snapshot(subject);
    const read = vista.db.prepare<[string], { snapshot_json: string }>(
      'SELECT snapshot_json FROM vista_competition_sources WHERE id = ?',
    );
    const save = vista.db.prepare('UPDATE vista_competition_sources SET snapshot_json = ? WHERE id = ?');
    const reordered = JSON.parse(read.get(competitionId)!.snapshot_json, (_, value: unknown) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).reverse())
        : value,
    );
    const original = JSON.stringify(reordered);
    save.run(original, competitionId);
    expect((await vista.source.snapshot(subject)).revision).toBe(first.revision);
    expect(read.get(competitionId)!.snapshot_json).toBe(original);
    reordered.ranking.revision = 'old-ranking';
    save.run(JSON.stringify(reordered), competitionId);
    const updated = await vista.source.snapshot(subject);
    expect(updated.revision).toBe(first.revision + 1);
    expect(JSON.parse(read.get(competitionId)!.snapshot_json)).toMatchObject({
      capturedAt: updated.capturedAt,
      revision: updated.revision,
      ranking: updated.ranking,
    });
  });

  it('detects missing/reordered upstream history instead of certifying a fabricated target', async () => {
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    fire(snapshot);
    vista.source.observe(snapshot);
    const incomplete = await vista.source.snapshot(`${competitionId}:relay`);
    expect(incomplete.participants[0]!.historyComplete).toBe(false);
    expect(incomplete.participants[0]!.shots).toEqual([]);
    vista.journal.append(shot());
    const repaired = await vista.source.snapshot(`${competitionId}:relay`);
    expect(repaired.participants[0]!.historyComplete).toBe(true);
    expect(repaired.revision).toBeGreaterThan(incomplete.revision);
    vista.source.observe(control(vista.registry));
    expect((await vista.source.snapshot(`${competitionId}:relay`)).participants[0]!.shotCount).toBe(1);
  });
});
