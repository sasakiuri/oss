import type {
  CommandSequenceCapability,
  FinalCommandScriptCapability,
  RuleCommandScriptStep,
  RuleCommandSeriesTarget,
  RuleStage,
} from '../RulePack';

import { checkpoint, step, withEffect } from './commandScriptSteps';

interface Issf10mFinalCommandScriptOptions {
  readonly idPrefix: string;
  readonly callToLineLeadSeconds: number;
  readonly takePositionsLeadSeconds: number;
  readonly stages: readonly [RuleStage, ...RuleStage[]];
  readonly ruleReferences: {
    readonly reporting: string;
    readonly callToLine: string;
    readonly preparation: string;
    readonly multiShot: string;
    readonly singleShot: string;
    readonly checkpoint: string;
    readonly completion: string;
    readonly shootOff: string;
  };
}

const PREPARATION_WARNING_SECONDS = 30;

/** Builds the official 2026 10m Final command order without application concerns. */
export function build10mFinalCommands(
  options: Issf10mFinalCommandScriptOptions,
): CommandSequenceCapability & { readonly finalScript: FinalCommandScriptCapability } {
  const preparationAndSightingSeconds = options.stages[0].timer.durationSeconds;
  return {
    preparationAndSightingSeconds,
    preparationWarningsAtRemainingSeconds: [PREPARATION_WARNING_SECONDS],
    matchWarningsAtRemainingSeconds: [],
    resetPauseSeconds: 60,
    finalScript: {
      version: 'ISSF-2026-02-conformance-2',
      source: {
        organization: 'ISSF',
        title: 'Commands and Announcements for Finals 2026',
        version: 'February 2026',
      },
      main: [
        ...preparationSteps(options, preparationAndSightingSeconds),
        ...matchSteps(options),
        ...completionSteps(options),
      ],
      shootOff: shootOffSteps(options),
    },
  };
}

function preparationSteps(
  options: Issf10mFinalCommandScriptOptions,
  preparationAndSightingSeconds: number,
): RuleCommandScriptStep[] {
  const { idPrefix: prefix, ruleReferences } = options;
  const preparationStop = -65;
  return [
    step(
      prefix,
      'reporting',
      'OFFICIAL',
      'CHECK',
      'Finalists must report to the Preparation Area.',
      ruleReferences.reporting,
      {
        mode: 'SCHEDULED_START_OFFSET',
        offsetSeconds: -1800,
      },
    ),
    step(prefix, 'athletes-to-line', 'CRO', 'COMMAND', 'ATHLETES TO THE LINE', ruleReferences.callToLine, {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: -options.callToLineLeadSeconds,
    }),
    step(
      prefix,
      'presentation',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Present the finalists in firing-point order, followed by the Jury Member-in-Charge and Chief Range Officer.',
      ruleReferences.callToLine,
      { mode: 'MANUAL' },
    ),
    step(prefix, 'take-positions', 'CRO', 'COMMAND', 'TAKE YOUR POSITIONS', ruleReferences.preparation, {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: -options.takePositionsLeadSeconds,
    }),
    withEffect(
      step(
        prefix,
        'preparation-start',
        'CRO',
        'COMMAND',
        'FIVE MINUTES PREPARATION AND SIGHTING TIME ... START',
        ruleReferences.preparation,
        { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: preparationStop - preparationAndSightingSeconds },
      ),
      {
        type: 'OPEN_FIRING',
        purpose: 'SIGHTING',
        participantSelection: 'ALL_ACTIVE',
        durationSeconds: preparationAndSightingSeconds,
      },
    ),
    step(
      prefix,
      'welcome-and-format',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Welcome spectators, introduce the event, and explain the Final format during Preparation and Sighting.',
      ruleReferences.preparation,
      { mode: 'MANUAL' },
    ),
    step(prefix, 'preparation-warning', 'CRO', 'COMMAND', '30 SECONDS', ruleReferences.preparation, {
      mode: 'SCHEDULED_START_OFFSET',
      offsetSeconds: preparationStop - PREPARATION_WARNING_SECONDS,
    }),
    withEffect(
      step(prefix, 'preparation-stop', 'CRO', 'COMMAND', 'STOP ... UNLOAD', ruleReferences.preparation, {
        mode: 'SCHEDULED_START_OFFSET',
        offsetSeconds: preparationStop,
      }),
      { type: 'CLOSE_FIRING', purpose: 'SIGHTING' },
    ),
    step(
      prefix,
      'brief-explanation',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Give the brief explanation of the Final before MATCH firing.',
      ruleReferences.preparation,
      { mode: 'MANUAL' },
    ),
    step(
      prefix,
      'match-targets-ready',
      'OFFICIAL',
      'CHECK',
      'Confirm with the Control Room that all targets and the scoreboard are cleared and set to MATCH.',
      ruleReferences.preparation,
      { mode: 'MANUAL' },
    ),
  ];
}

function matchSteps(options: Issf10mFinalCommandScriptOptions): RuleCommandScriptStep[] {
  const { stages, idPrefix: prefix, ruleReferences } = options;
  const lastMatch = stages.map((stage) => stage.phase).lastIndexOf('MATCH');
  const steps: RuleCommandScriptStep[] = [];
  let cumulativeMatchShots = 0;
  for (const [stageIndex, stage] of stages.entries()) {
    if (stage.phase !== 'MATCH') continue;
    const { durationSeconds } = stage.timer;
    for (const [seriesIndex, { shots }] of stage.series.entries()) {
      const seriesNumber = seriesIndex + 1;
      const lastSeries = stageIndex === lastMatch && seriesNumber === stage.series.length;
      const target = { stageId: stage.id, stageIndex, seriesIndex };
      steps.push(
        ...firingSteps(options, {
          target,
          durationSeconds,
          shots,
          firstSeries: steps.length === 0,
          lastSeries,
        }),
      );

      cumulativeMatchShots += shots;
      const elimination =
        stage.elimination !== undefined && seriesNumber % (stage.elimination.checkpointEverySeries ?? 1) === 0;
      if (elimination) steps.push(...checkpointSteps(options, cumulativeMatchShots, lastSeries));
      if (!lastSeries) {
        steps.push(
          step(
            prefix,
            `commentary-${stage.id}-${seriesNumber}`,
            'ANNOUNCER',
            'ANNOUNCEMENT',
            commentary(shots, seriesNumber, stage.series.length, elimination),
            `${ruleReferences.multiShot}, ${ruleReferences.singleShot}`,
            { mode: 'MANUAL' },
          ),
        );
      }
    }
  }
  if (!steps.length) throw new Error('A Final command script requires at least one MATCH series');
  return steps;
}

interface FiringSeries {
  readonly target: RuleCommandSeriesTarget;
  readonly durationSeconds: number;
  readonly shots: number;
  readonly firstSeries: boolean;
  readonly lastSeries: boolean;
}

function firingSteps(
  { idPrefix: prefix, ruleReferences }: Issf10mFinalCommandScriptOptions,
  { target, durationSeconds, shots, firstSeries, lastSeries }: FiringSeries,
): RuleCommandScriptStep[] {
  const suffix = `${target.stageId}-${target.seriesIndex + 1}`;
  const limits = { durationSeconds, shotsPerParticipant: shots };
  const singleShot = shots === 1;
  const reference = singleShot ? ruleReferences.singleShot : ruleReferences.multiShot;
  const loadText = firstSeries
    ? 'FOR THE FIRST COMPETITION SERIES ... LOAD'
    : singleShot
      ? 'FOR THE NEXT COMPETITION SHOT ... LOAD'
      : 'FOR THE NEXT COMPETITION SERIES ... LOAD';
  return [
    withEffect(
      step(
        prefix,
        `load-${suffix}`,
        'CRO',
        'COMMAND',
        loadText,
        reference,
        firstSeries ? { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: -5 } : { mode: 'MANUAL' },
      ),
      { type: 'LOAD', purpose: 'MATCH', participantSelection: 'ALL_ACTIVE', target },
    ),
    withEffect(
      step(
        prefix,
        `start-${suffix}`,
        'CRO',
        'COMMAND',
        'START',
        reference,
        firstSeries
          ? { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: 0 }
          : { mode: 'AFTER_PREVIOUS', delaySeconds: 5 },
      ),
      {
        type: 'OPEN_FIRING',
        purpose: 'MATCH',
        participantSelection: 'ALL_ACTIVE',
        ...limits,
        target,
      },
    ),
    withEffect(
      step(prefix, `stop-${suffix}`, 'CRO', 'COMMAND', lastSeries ? 'STOP ... UNLOAD' : 'STOP', reference, {
        mode: 'TIME_OR_ALL_SHOTS',
        ...limits,
      }),
      { type: 'CLOSE_FIRING', purpose: 'MATCH', target },
    ),
  ];
}

function checkpointSteps(
  { idPrefix: prefix, ruleReferences }: Issf10mFinalCommandScriptOptions,
  cumulativeMatchShots: number,
  lastSeries: boolean,
): RuleCommandScriptStep[] {
  return [
    checkpoint(
      prefix,
      `checkpoint-${cumulativeMatchShots}`,
      cumulativeMatchShots,
      lastSeries
        ? 'Confirm the gold and silver medal positions and resolve any tie before Final completion.'
        : 'Confirm the Final checkpoint, resolve any tie, and retire only the confirmed lowest participant.',
      ruleReferences.checkpoint,
    ),
    step(
      prefix,
      `safety-${cumulativeMatchShots}`,
      'OFFICIAL',
      'CHECK',
      lastSeries
        ? 'Confirm all firearms are unloaded with actions open and safety flags inserted.'
        : 'Confirm each eliminated finalist has unloaded, opened the action, inserted a safety flag, and stepped back.',
      ruleReferences.checkpoint,
      { mode: 'MANUAL' },
    ),
  ];
}

function commentary(shots: number, seriesNumber: number, seriesCount: number, elimination: boolean): string {
  if (shots > 1 && seriesNumber === 1)
    return 'Comment for 15-20 seconds on the current ranking and notable scores; do not announce individual shot scores.';
  if (shots > 1 && seriesNumber === seriesCount)
    return 'Comment for 15-20 seconds on the ranking and explain that single shots and eliminations now begin.';
  if (elimination)
    return 'Recognize the eliminated finalist and comment for 15-20 seconds on the remaining ranking and notable scores.';
  return 'Comment for 15-20 seconds on the current ranking and indicate who may be eliminated after the next shot.';
}

function completionSteps({
  idPrefix: prefix,
  ruleReferences,
}: Issf10mFinalCommandScriptOptions): RuleCommandScriptStep[] {
  return [
    step(
      prefix,
      'completion-clearance',
      'OFFICIAL',
      'CHECK',
      'Confirm with the Control Room that there are no unresolved ties or protests and that the current Final result list is approved.',
      ruleReferences.completion,
      { mode: 'MANUAL' },
    ),
    withEffect(
      step(prefix, 'declare-results', 'CRO', 'DECLARATION', 'RESULTS ARE FINAL', ruleReferences.completion, {
        mode: 'MANUAL',
      }),
      { type: 'DECLARE_RESULTS' },
    ),
    step(
      prefix,
      'medallist-presentation',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Present the bronze, silver, and gold medallists by country and name.',
      ruleReferences.completion,
      { mode: 'MANUAL' },
    ),
  ];
}

function shootOffSteps({
  idPrefix: prefix,
  ruleReferences,
}: Issf10mFinalCommandScriptOptions): RuleCommandScriptStep[] {
  const limits = { durationSeconds: 50, shotsPerParticipant: 1 };
  return [
    step(
      prefix,
      'shoot-off-announce',
      'CRO',
      'ANNOUNCEMENT',
      'Announce the family names and firing points of the tied participants only.',
      ruleReferences.shootOff,
      { mode: 'MANUAL' },
    ),
    withEffect(
      step(prefix, 'shoot-off-load', 'CRO', 'COMMAND', 'FOR THE SHOOT-OFF SHOT ... LOAD', ruleReferences.shootOff, {
        mode: 'MANUAL',
      }),
      { type: 'LOAD', purpose: 'SHOOT_OFF', participantSelection: 'TIED_ONLY' },
    ),
    withEffect(
      step(prefix, 'shoot-off-start', 'CRO', 'COMMAND', 'START', ruleReferences.shootOff, {
        mode: 'AFTER_PREVIOUS',
        delaySeconds: 5,
      }),
      {
        type: 'OPEN_FIRING',
        purpose: 'SHOOT_OFF',
        participantSelection: 'TIED_ONLY',
        ...limits,
      },
    ),
    withEffect(
      step(prefix, 'shoot-off-stop', 'CRO', 'COMMAND', 'STOP', ruleReferences.shootOff, {
        mode: 'TIME_OR_ALL_SHOTS',
        ...limits,
      }),
      { type: 'CLOSE_FIRING', purpose: 'SHOOT_OFF' },
    ),
    step(
      prefix,
      'shoot-off-commentary',
      'ANNOUNCER',
      'ANNOUNCEMENT',
      'Comment on the tie-break situation for no more than ten seconds.',
      ruleReferences.shootOff,
      { mode: 'MANUAL' },
    ),
    withEffect(
      step(
        prefix,
        'shoot-off-checkpoint',
        'OFFICIAL',
        'CHECK',
        'Confirm whether the tie is broken; repeat this branch if it is not.',
        ruleReferences.shootOff,
        { mode: 'MANUAL' },
      ),
      { type: 'CHECKPOINT' },
    ),
  ];
}
