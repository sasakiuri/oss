import { describe, expect, it } from 'vitest';
import type { CompetitionShotObservation } from '@/main/modules/mqtt';
import { archivedOriginalConflicts } from '@/main/modules/observation-reviews';

function receipt(
  id: string,
  shot: string,
  value: number,
  options: { origin?: string; session?: string; replay?: boolean } = {},
) {
  const session = options.session ?? 'session';
  const observation = options.origin ?? 'original';
  return {
    id,
    competitionId: 'competition',
    laneId: 'one',
    sessionId: session,
    shotId: shot,
    sourceObservationId: observation,
    observedAt: new Date(0),
    payloadJson: JSON.stringify({
      shotId: shot,
      observationId: observation,
      sessionId: session,
      rawScoreX10: value,
      isReplay: options.replay ?? false,
      publishedAt: new Date(id.length).toISOString(),
    }),
  } as CompetitionShotObservation;
}

describe('conflicting archived originals', () => {
  it('opens one case per disputed identifier and keeps its revision for identical redeliveries', () => {
    const original = receipt('first', 's', 80),
      copy = receipt('first-copy', 's', 80, { replay: true }),
      amended = receipt('second', 's', 70),
      third = receipt('third', 's', 60);
    expect(archivedOriginalConflicts([original, copy])).toEqual([]);
    const [c] = archivedOriginalConflicts([original, amended]);
    expect(c!.subject).toMatchObject({ kind: 'CONFLICTING_ORIGINAL', id: 'conflict:one:shot:s' });
    expect(c!.subject.detail).toContain('second');
    expect(archivedOriginalConflicts([amended, copy, original]).map((v) => v.subject.revision)).toEqual([
      c!.subject.revision,
    ]);
    expect(archivedOriginalConflicts([original, amended, third])[0]!.subject.revision).not.toBe(c!.subject.revision);
  });
  it('finds an original observation reused by distinct shots and retains all affected sessions', () => {
    const [c] = archivedOriginalConflicts([receipt('one', 'a', 80), receipt('two', 'b', 80, { session: 'another' })]);
    expect(c!.subject.id).toBe('conflict:one:observation:original');
    expect([...c!.sessionIds]).toEqual(['session', 'another']);
    expect([...c!.shotIds]).toEqual(['a', 'b']);
  });
});
