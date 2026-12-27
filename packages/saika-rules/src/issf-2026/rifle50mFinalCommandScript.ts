import type {
  RuleStage,
  FinalRankingCheckpoint,
  FinalCommandScriptCapability,
  RuleCommandScriptStep,
  RuleCommandSeriesTarget,
} from '../RulePack';

import { checkpoint, matchSeriesSteps, step, withEffect } from './commandScriptSteps';

const PREFIX = 'issf.2026.r3p-final';

/** Official February 2026 command order for the 50m Rifle 3 Positions Final. */
export function buildIssf50mThreePositionsFinalCommandScript(
  stages: readonly [RuleStage, RuleStage, RuleStage, RuleStage],
  checkpoints: readonly FinalRankingCheckpoint[],
): FinalCommandScriptCapability {
  const [preparation, opening, standing, singles] = stages;
  const [eighth, seventh, ...singleCheckpoints] = checkpoints;
  return {
    version: 'ISSF-2026-02-50m-3p-conformance-2',
    source: {
      organization: 'ISSF',
      title: 'Commands and Announcements for Finals 2026 — 50m Rifle 3 Positions',
      version: 'February 2026',
    },
    main: [
      ...preparationSteps(preparation),
      ...kneelingAndProneSteps(opening, stages.indexOf(opening)),
      ...standingSeriesSteps(standing, stages.indexOf(standing)),
      ...doubleEliminationSteps(eighth!, seventh!),
      ...singleShotSteps(singles, stages.indexOf(singles), singleCheckpoints),
      ...completionSteps(),
    ],
    shootOff: shootOffSteps(),
  };
}

function preparationSteps(preparation: RuleStage): RuleCommandScriptStep[] {
  const preparationStop = -65;
  return [
    step(PREFIX, 'reporting', 'OFFICIAL', 'CHECK', 'Finalists must report to the Preparation Area.', '6.17.1.3', {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: -1800,
    }),
    step(PREFIX, 'athletes-to-line', 'CRO', 'COMMAND', 'ATHLETES TO THE LINE', '6.17.3(d)', {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: -600,
    }),
    step(
      PREFIX,
      'presentation',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Present the finalists in firing-point order, followed by the Jury Member-in-Charge and Chief Range Officer.',
      '6.17.3(d)',
      { mode: 'MANUAL' },
    ),
    step(PREFIX, 'take-positions', 'CRO', 'COMMAND', 'TAKE YOUR POSITIONS', '6.17.3(d)', {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: -395,
    }),
    withEffect(
      step(
        PREFIX,
        'preparation-start',
        'CRO',
        'COMMAND',
        'FIVE MINUTES PREPARATION AND SIGHTING TIME ... START',
        '6.17.3(d)',
        {
          mode: 'SCHEDULED_START_OFFSET',
          offsetSeconds: preparationStop - preparation.timer.durationSeconds,
        },
      ),
      {
        type: 'OPEN_FIRING',
        purpose: 'SIGHTING',
        participantSelection: 'ALL_ACTIVE',
        durationSeconds: preparation.timer.durationSeconds,
      },
    ),
    step(
      PREFIX,
      'welcome-and-format',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Welcome spectators, introduce the event, and explain the Final format during Preparation and Sighting.',
      '6.17.3(d)',
      { mode: 'MANUAL' },
    ),
    step(PREFIX, 'preparation-warning', 'CRO', 'COMMAND', '30 SECONDS', '6.17.3(d)', {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: preparationStop - 30,
    }),
    withEffect(
      step(PREFIX, 'preparation-stop', 'CRO', 'COMMAND', 'STOP', '6.17.3(d)', {
        mode: 'SCHEDULED_START_OFFSET',
        offsetSeconds: preparationStop,
      }),
      { type: 'CLOSE_FIRING', purpose: 'SIGHTING' },
    ),
    step(
      PREFIX,
      'brief-explanation',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Give the brief explanation of the Final before MATCH firing.',
      '6.17.3(d)',
      { mode: 'MANUAL' },
    ),
    step(
      PREFIX,
      'match-targets-ready',
      'OFFICIAL',
      'CHECK',
      'Confirm with the Control Room that all targets and the scoreboard are cleared and set to MATCH.',
      '6.17.3(d)',
      { mode: 'MANUAL' },
    ),
  ];
}

function kneelingAndProneSteps(opening: RuleStage, stageIndex: number): RuleCommandScriptStep[] {
  const scored = opening.series.filter((series) => series.shots > 0);
  const firstBlock = target(opening.id, stageIndex, 0, scored.length);
  const matchDuration = opening.timer.durationSeconds;
  return [
    step(
      PREFIX,
      'twenty-two-minute-command',
      'CRO',
      'COMMAND',
      'FINALISTS HAVE TWENTY-TWO MINUTES TO FIRE TEN SHOTS IN EACH OF THE KNEELING AND PRONE POSITIONS AND PREPARE FOR THE STANDING POSITION.',
      '6.17.3(e)',
      { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: -15 },
    ),
    withEffect(
      step(PREFIX, 'start-kneeling-prone', 'CRO', 'COMMAND', 'MATCH FIRING ... START', '6.17.3(e)', {
        mode: 'SCHEDULED_START_OFFSET',
        offsetSeconds: 0,
      }),
      {
        type: 'OPEN_FIRING',
        purpose: 'MATCH',
        participantSelection: 'ALL_ACTIVE',
        durationSeconds: matchDuration,
        shotsPerParticipant: scored.reduce((count, series) => count + series.shots, 0),
        target: firstBlock,
      },
    ),
    step(
      PREFIX,
      'kneeling-prone-commentary',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Comment throughout the kneeling, changeover, prone, and standing-preparation period; do not announce individual shot scores.',
      '6.17.3(e)-(f)',
      { mode: 'MANUAL' },
    ),
    step(PREFIX, 'five-minutes', 'CRO', 'COMMAND', 'FIVE MINUTES', '6.17.3(f)', {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: matchDuration - 300,
    }),
    step(PREFIX, 'thirty-seconds', 'CRO', 'COMMAND', '30 SECONDS', '6.17.3(f)', {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: matchDuration - 30,
    }),
    withEffect(
      step(PREFIX, 'stop-kneeling-prone', 'CRO', 'COMMAND', 'STOP', '6.17.3(f)', {
        mode: 'SCHEDULED_START_OFFSET',
        offsetSeconds: matchDuration,
      }),
      { type: 'CLOSE_FIRING', purpose: 'MATCH', target: firstBlock },
    ),
  ];
}

function standingSeriesSteps(standing: RuleStage, stageIndex: number): RuleCommandScriptStep[] {
  const steps = [
    step(
      PREFIX,
      'standing-format-commentary',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Comment for 15-20 seconds on the ranking and explain the two commanded five-shot Standing series.',
      '6.17.3(g)',
      { mode: 'MANUAL' },
    ),
  ];

  for (const [seriesIndex, series] of standing.series.entries()) {
    steps.push(
      ...matchSeriesSteps(PREFIX, `standing-series-${seriesIndex + 1}`, '6.17.3(g)', {
        target: target(standing.id, stageIndex, seriesIndex),
        durationSeconds: standing.timer.durationSeconds,
        shotsPerParticipant: series.shots,
        loadText: 'FOR THE NEXT COMPETITION SERIES ... LOAD',
        loadTiming: seriesIndex === 0 ? { mode: 'AFTER_PREVIOUS', delaySeconds: 30 } : { mode: 'MANUAL' },
        unload: false,
      }),
      step(
        PREFIX,
        `commentary-standing-series-${seriesIndex + 1}`,
        'ANNOUNCER',
        'ANNOUNCEMENT',
        seriesIndex === 0
          ? 'Comment for 15-20 seconds on the ranking and explain that two finalists will be eliminated after the next series.'
          : 'Recognize the eighth- and seventh-place finalists and explain that single-shot eliminations now begin.',
        '6.17.3(g)-(h)',
        { mode: 'MANUAL' },
      ),
    );
  }
  return steps;
}

function doubleEliminationSteps(
  eighth: FinalRankingCheckpoint,
  seventh: FinalRankingCheckpoint,
): RuleCommandScriptStep[] {
  return [
    checkpoint(
      PREFIX,
      `checkpoint-${eighth.afterMatchShot}-rank-${eighth.rank}`,
      eighth.afterMatchShot,
      `Confirm rank ${eighth.rank}, resolving the special countback or a shoot-off before retiring the finalist.`,
      '6.17.3(h)-(i)',
    ),
    checkpoint(
      PREFIX,
      `checkpoint-${seventh.afterMatchShot}-rank-${seventh.rank}`,
      seventh.afterMatchShot,
      `Confirm rank ${seventh.rank} after rank ${eighth.rank} is recorded, resolving the special countback or a shoot-off as required.`,
      '6.17.3(h)-(i)',
    ),
    step(
      PREFIX,
      `safety-${seventh.afterMatchShot}`,
      'OFFICIAL',
      'CHECK',
      'Confirm both eliminated finalists have unloaded, opened the actions, inserted safety flags, and stepped back.',
      '6.17.3(h)',
      { mode: 'MANUAL' },
    ),
  ];
}

function singleShotSteps(
  singles: RuleStage,
  stageIndex: number,
  checkpoints: readonly FinalRankingCheckpoint[],
): RuleCommandScriptStep[] {
  const steps: RuleCommandScriptStep[] = [];
  for (const [seriesIndex, series] of singles.series.entries()) {
    const { afterMatchShot: shotNumber, rank } = checkpoints[seriesIndex]!;
    const last = seriesIndex === singles.series.length - 1;
    steps.push(
      ...matchSeriesSteps(PREFIX, `shot-${shotNumber}`, '6.17.3(h)', {
        target: target(singles.id, stageIndex, seriesIndex),
        durationSeconds: singles.timer.durationSeconds,
        shotsPerParticipant: series.shots,
        loadText: 'FOR THE NEXT COMPETITION SHOT ... LOAD',
        loadTiming: { mode: 'MANUAL' },
        unload: last,
      }),
      checkpoint(
        PREFIX,
        `checkpoint-${shotNumber}`,
        shotNumber,
        last
          ? 'Confirm the gold and silver medal positions and resolve any tie before Final completion.'
          : `Confirm the finalist in rank ${rank}, resolving any tie before retiring that finalist.`,
        '6.17.3(h)-(i)',
      ),
      step(
        PREFIX,
        `safety-${shotNumber}`,
        'OFFICIAL',
        'CHECK',
        last
          ? 'Confirm all rifles are unloaded with actions open and safety flags inserted.'
          : 'Confirm the eliminated finalist has unloaded, opened the action, inserted a safety flag, and stepped back.',
        '6.17.3(h)',
        { mode: 'MANUAL' },
      ),
    );
    if (!last) {
      steps.push(
        step(
          PREFIX,
          `commentary-shot-${shotNumber}`,
          'ANNOUNCER',
          'ANNOUNCEMENT',
          'Recognize the eliminated finalist and comment for 15-20 seconds on the remaining ranking and notable scores.',
          '6.17.3(h)',
          { mode: 'MANUAL' },
        ),
      );
    }
  }
  return steps;
}

function completionSteps(): RuleCommandScriptStep[] {
  return [
    step(
      PREFIX,
      'completion-clearance',
      'OFFICIAL',
      'CHECK',
      'Confirm with the Control Room that there are no unresolved ties or protests and that the current Final result list is approved.',
      '6.17.3(j)',
      { mode: 'MANUAL' },
    ),
    withEffect(
      step(PREFIX, 'declare-results', 'CRO', 'DECLARATION', 'RESULTS ARE FINAL', '6.17.3(j)', { mode: 'MANUAL' }),
      {
        type: 'DECLARE_RESULTS',
      },
    ),
    step(
      PREFIX,
      'medallist-presentation',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Present the bronze, silver, and gold medallists by country and name.',
      '6.17.1.14(q), 6.17.3(j)',
      { mode: 'MANUAL' },
    ),
  ];
}

function shootOffSteps(): RuleCommandScriptStep[] {
  return [
    step(
      PREFIX,
      'shoot-off-announce',
      'CRO',
      'ANNOUNCEMENT',
      'Announce the family names and firing points of the tied finalists only.',
      '6.17.3(i)',
      { mode: 'MANUAL' },
    ),
    withEffect(
      step(PREFIX, 'shoot-off-load', 'CRO', 'COMMAND', 'FOR THE SHOOT-OFF SHOT ... LOAD', '6.17.3(i)', {
        mode: 'MANUAL',
      }),
      { type: 'LOAD', purpose: 'SHOOT_OFF', participantSelection: 'TIED_ONLY' },
    ),
    withEffect(
      step(PREFIX, 'shoot-off-start', 'CRO', 'COMMAND', 'START', '6.17.3(i)', {
        mode: 'AFTER_PREVIOUS',
        delaySeconds: 5,
      }),
      {
        type: 'OPEN_FIRING',
        purpose: 'SHOOT_OFF',
        participantSelection: 'TIED_ONLY',
        durationSeconds: 50,
        shotsPerParticipant: 1,
      },
    ),
    withEffect(
      step(PREFIX, 'shoot-off-stop', 'CRO', 'COMMAND', 'STOP', '6.17.3(i)', {
        mode: 'TIME_OR_ALL_SHOTS',
        durationSeconds: 50,
        shotsPerParticipant: 1,
      }),
      { type: 'CLOSE_FIRING', purpose: 'SHOOT_OFF' },
    ),
    step(
      PREFIX,
      'shoot-off-commentary',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Comment on the tie-break situation for no more than ten seconds.',
      '6.17.3(i)',
      { mode: 'MANUAL' },
    ),
    withEffect(
      step(
        PREFIX,
        'shoot-off-checkpoint',
        'OFFICIAL',
        'CHECK',
        'Confirm whether the tie is broken; repeat this branch if it is not.',
        '6.17.3(i)',
        { mode: 'MANUAL' },
      ),
      { type: 'CHECKPOINT' },
    ),
  ];
}

function target(
  stageId: string,
  stageIndex: number,
  seriesIndex: number,
  seriesCount?: number,
): RuleCommandSeriesTarget {
  return { stageId, stageIndex, seriesIndex, ...(seriesCount ? { seriesCount } : {}) };
}
