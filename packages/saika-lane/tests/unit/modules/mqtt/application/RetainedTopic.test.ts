// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { isCompetitionTopic, laneRetainedTopics } from '@/main/modules/mqtt/application/RetainedTopic';

function recorder() {
  const calls: string[] = [];
  const record =
    (name: string) =>
    async (...args: unknown[]): Promise<void> => {
      calls.push(`${name}${args.map((arg) => ` ${String(arg)}`).join('')}`);
    };
  const state = (name: string) => ({ publishCurrentState: record(name), clear: record(`clear ${name}`) });
  const topics = laneRetainedTopics({
    safetyState: state('safety'),
    rangeOfficerRequest: state('range officer'),
    qualificationMalfunctionSignal: state('malfunction'),
    estComplaintSignal: state('EST complaint'),
    competitionState: state('competition state'),
    score: { publishCurrentScore: record('score'), clear: record('clear score') },
    assignment: { publishCurrentAssignment: record('assignment'), clear: record('clear assignment') },
    timedTargetState: state('timed target'),
    qualificationRecoveryState: state('recovery'),
  });
  return { calls, topics };
}

describe('laneRetainedTopics', () => {
  it('lists the Lane retained topics in publication order with their scopes', async () => {
    const { calls, topics } = recorder();

    for (const topic of topics) await topic.publish('competition-1');

    expect(topics.map((topic) => topic.scope)).toEqual([
      'lane',
      'ready',
      'ready',
      'ready',
      'competition',
      'competition',
      'assignment',
      'competition',
      'competition',
    ]);
    expect(calls).toEqual([
      'safety',
      'range officer',
      'malfunction',
      'EST complaint',
      'competition state',
      'score',
      'assignment competition-1',
      'timed target competition-1',
      'recovery competition-1',
    ]);
  });

  it('publishes the latest timed-target and recovery state on connect and clears the competition topics in order', async () => {
    const { calls, topics } = recorder();
    const competitionTopics = topics.filter(isCompetitionTopic);

    for (const topic of competitionTopics) await topic.publishOnConnect?.();
    for (const topic of competitionTopics) await topic.clear('competition-1', 'lane-1');

    expect(calls).toEqual([
      'timed target',
      'recovery',
      'clear competition state competition-1 lane-1',
      'clear score competition-1 lane-1',
      'clear assignment competition-1 lane-1',
      'clear timed target competition-1 lane-1',
      'clear recovery competition-1 lane-1',
    ]);
  });
});
