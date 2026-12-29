// SPDX-License-Identifier: Apache-2.0
import type { VistaIdentity, VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type {
  ICompetitionCatalog,
  ICompetitionRepository,
} from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type {
  CompetitionShootOffWindow,
  ICompetitionShootOffShotOutbox,
  ICompetitionShootOffControl,
} from '@/main/modules/competition-shoot-off';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { Session } from '@/main/modules/session/domain/Session';

import {
  nextVistaRun,
  changedVistaArchives,
  unconfirmedVistaArchives,
  type LaneVistaArchive,
} from './LaneVistaArchive';
import type { LaneVistaCatalog } from './LaneVistaCatalog';
import {
  createVistaShotHistory,
  vistaSessionWindow,
  type LaneVistaShotContext,
  type VistaSessionHistory,
} from './LaneVistaHistory';
import { laneVistaDefinition, projectVistaRun, sameVistaInput } from './LaneVistaProjection';
import { selectVistaClock } from './selectVistaClock';

export interface LaneVistaInputs {
  identity: VistaIdentity;
  competitions: Pick<ICompetitionRepository, 'findById'>;
  catalog: ICompetitionCatalog;
  sessions: Pick<ISessionRepository, 'findById' | 'readResetEpoch'>;
  timer: Pick<ICompetitionTimer, 'sample'>;
  readShotContexts: (competitionId: string, session: Session) => ReadonlyMap<string, LaneVistaShotContext>;
  interruptions: Pick<ICompetitionInterruptionControl, 'get'>;
  shootOffs: Pick<ICompetitionShootOffControl, 'getState'>;
  shootOffShots: Pick<ICompetitionShootOffShotOutbox, 'iterationsByShot'>;
}

interface CaptureRequest {
  id: string;
  laneName: string;
  archives: ReadonlyMap<string, LaneVistaArchive>;
  subjects: Pick<LaneVistaCatalog, 'allow' | 'unsupportedDefinition'>;
}

/** Collect each session synchronously so the caller controls when to recheck the competition. */
function createHistoryCollector(
  options: Pick<LaneVistaInputs, 'readShotContexts' | 'shootOffShots'>,
  id: string,
  previous: VistaSnapshot | undefined,
  shootOff: CompetitionShootOffWindow | null,
) {
  const historyForSession = createVistaShotHistory(
    previous?.participants.flatMap((participant) => participant.shots) ?? [],
    shootOff,
  );
  const history: VistaSessionHistory[] = [];
  const shotIds = new Set<string>();

  function append(linked: Session, stage: number) {
    const observed = options.readShotContexts(id, linked);
    // The outbox needs ordered IDs per session. Reset detection uses membership across the same history.
    const sessionShotIds: string[] = [];
    for (const { id: shotId } of linked.allShots) {
      sessionShotIds.push(shotId);
      shotIds.add(shotId);
    }
    const iterations = options.shootOffShots.iterationsByShot(id, sessionShotIds);
    history.push({
      session: linked,
      stage,
      ...historyForSession(sessionShotIds, observed, iterations),
    });
  }
  return { history, shotIds, append };
}

interface ClockRequest {
  id: string;
  competition: CompetitionState;
  shootOff: CompetitionShootOffWindow | null;
  previous: VistaSnapshot['clock'];
  revision: number;
}

/** Only an active competition contributes interruptions. Idle and waiting phases skip the timer. */
function readCompetitionClock(
  { interruptions, timer, identity }: Pick<LaneVistaInputs, 'interruptions' | 'timer' | 'identity'>,
  { id, competition, shootOff, previous, revision }: ClockRequest,
) {
  const interruption = competition.phase === 'ACTIVE' ? interruptions.get(id) : null;
  const sampledClock = ['IDLE', 'STAGE_ENTERED', 'SERIES_ENTERED'].includes(competition.phase)
    ? null
    : timer.sample(id);
  const clock = selectVistaClock({
    shootOff,
    previous,
    finished: competition.phase === 'FINISHED',
    sampledClock,
    interruption,
    revision,
    label: competition.currentStageConfig.name,
    bootId: identity.bootId,
    now: Date.now(),
  });
  return { interruption, clock };
}

/**
 * Read one coherent competition image. A concurrent transition defers the
 * update (null). An unchanged image needs no writes ([]). The caller persists
 * accepted changes outside the per-competition error boundary.
 */
export async function captureLaneCompetition(
  options: LaneVistaInputs,
  { id, laneName, archives, subjects }: CaptureRequest,
): Promise<LaneVistaArchive[] | null> {
  const { competitions, catalog, sessions, timer, identity } = options;
  const competition = await competitions.findById(id);
  if (!competition) {
    return unconfirmedVistaArchives(archives.get(id));
  }
  const links = catalog.sessionLinks(id) ?? [
    { sessionId: competition.sessionId, stage: competition.currentStageIndex },
  ];
  const readEpochs = () => Promise.all(links.map((link) => sessions.readResetEpoch(link.sessionId)));
  const sessionEpochs = await readEpochs();
  const { historyLinks, epochPrefix, includesStart } = vistaSessionWindow(links, sessionEpochs);
  const session = await sessions.findById(competition.sessionId);
  if (!session) {
    return unconfirmedVistaArchives(archives.get(id));
  }
  const definition = laneVistaDefinition(competition, session);
  if (!definition) {
    const subjectId = archives.get(id)?.snapshot.subjectId ?? id;
    subjects.unsupportedDefinition(subjectId, laneName, competition.config.name);
    return [];
  }
  const previousArchive = archives.get(id);
  const previous = previousArchive?.snapshot;
  const shootOffWindow = options.shootOffs.getState();
  const shootOff = shootOffWindow?.competitionId === id ? shootOffWindow : null;
  const { history, shotIds, append } = createHistoryCollector(options, id, previous, shootOff);
  let historyComplete = includesStart;
  for (const link of historyLinks) {
    const linked = link.sessionId === session.id ? session : await sessions.findById(link.sessionId);
    if (linked) append(linked, link.stage);
    else historyComplete = false;
  }
  // Reject a read spanning a session/stage transition. The next refresh supplies a coherent full image.
  const current = await competitions.findById(id);
  const currentEpochs = await readEpochs();
  if (
    !sameVistaInput(current, competition) ||
    !sameVistaInput(options.shootOffs.getState(), shootOffWindow) ||
    currentEpochs.some((epoch, index) => epoch !== sessionEpochs[index])
  )
    return null;
  subjects.allow(previous?.subjectId ?? id);
  const sessionIds = links.map((link) => link.sessionId);
  const run = nextVistaRun({
    id,
    previousArchive,
    shotIds,
    sessionIds,
    epochPrefix,
    fingerprint: definition.fingerprint,
  });
  const { interruption, clock } = readCompetitionClock(
    { timer, identity, interruptions: options.interruptions },
    {
      id,
      competition,
      shootOff,
      previous: previous?.clock ?? null,
      revision: run.revision,
    },
  );
  const snapshot = projectVistaRun(
    {
      sourceId: identity.sourceId,
      competition,
      session,
      definition,
      laneName,
      history,
      historyComplete,
      clock,
      interruption,
      shootOffSeries: shootOff ? shootOff.iteration - 1 : null,
    },
    run,
    previous,
  );
  return changedVistaArchives(
    previousArchive,
    { competitionId: id, incarnation: run.incarnation, sessionIds, snapshot },
    run.reset,
  );
}
