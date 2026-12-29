// SPDX-License-Identifier: Apache-2.0
import type { VistaDefinition, VistaParticipant, VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';
import { memo, useMemo } from 'react';

import type { ScreenConfig, SnapshotEntry } from '../../shared/model';
import { Target } from '../Target';
import { clockDisplay, filteredShots, scoreText, stateLabel, type DisplaySlot } from '../viewModel';

import { Clock } from './Clock';

const modeLabels = {
  match: { mode: 'MATCH', series: 'Series' },
  sighting: { mode: 'SIGHTING', series: 'Sighting series' },
  'shoot-off': { mode: 'SHOOT-OFF', series: 'Shoot-off series' },
} satisfies Record<VistaParticipant['mode'], { mode: string; series: string }>;

function targetSummary(participant: VistaParticipant, config: ScreenConfig, ranking: VistaSnapshot['ranking']) {
  const shots = filteredShots(participant, config);
  const stage = participant.series.filter((series) => series.stage === participant.currentStage);
  const stageTotal =
    stage.length && stage.every((series) => series.total !== null)
      ? stage.reduce((sum, series) => sum + (series.total ?? 0), 0)
      : null;
  // Sighting and shoot-off shots reuse positions. Only match fire has an authoritative series total.
  const seriesTotal =
    participant.mode === 'match'
      ? stage.find((series) => series.index === participant.currentSeries)?.total
      : undefined;
  const rankingRow = config.view === 'final' ? ranking?.rows.find((row) => row.id === participant.id) : undefined;
  return { shots, latest: shots.at(-1), stageTotal, seriesTotal, rankingRow };
}

const stripSize = 10;
const scoreFields = ['id', 'sequence', 'score', 'recorded', 'corrected'] as const;
type ScoreStripProps = {
  definition: Pick<VistaDefinition, 'scoring'>;
  shots: readonly Pick<VistaParticipant['shots'][number], (typeof scoreFields)[number]>[];
};

// IPC replaces the entire history, including scores that are unchanged or no longer visible.
function sameRecentScores(previous: ScoreStripProps, next: ScoreStripProps): boolean {
  if (previous.definition.scoring !== next.definition.scoring || previous.shots.length !== next.shots.length)
    return false;
  if (previous.shots === next.shots) return true;
  const start = Math.max(0, next.shots.length - stripSize);
  for (let i = next.shots.length - 1; i >= start; i--) {
    const a = previous.shots[i]!;
    const b = next.shots[i]!;
    for (const key of scoreFields) if (a[key] !== b[key]) return false;
  }
  return true;
}

const RecentScores = memo(function RecentScores({ definition, shots }: ScoreStripProps) {
  return (
    <div className="shot-strip" aria-label="Recent scores">
      {shots.slice(-stripSize).map((s) => (
        <span
          key={s.id}
          className={`${s.corrected ? 'corrected' : ''} ${!s.recorded ? 'unrecorded' : ''}`}
          title={`Shot ${s.sequence}${s.corrected ? ' · corrected' : ''}${!s.recorded ? ' · not recorded' : ''}`}
        >
          <small>{s.sequence}</small>
          {scoreText(s.score, definition)}
        </span>
      ))}
    </div>
  );
}, sameRecentScores);

function ReservedTarget({ slot }: { slot: DisplaySlot }) {
  const { selection, entry } = slot;
  return (
    <article className="athlete-card empty-athlete">
      <span className="eyebrow">
        {selection.label || (selection.follow === 'lane' ? 'Selected lane' : 'Selected athlete')}
      </span>
      <h2>{selection.label || slot.requestedId || 'Awaiting selection'}</h2>
      <p>{entry ? 'Selected target unavailable' : 'Waiting for source'}</p>
      <span className="muted">Position reserved</span>
    </article>
  );
}

type CardProps = { slot: DisplaySlot; config: ScreenConfig; now: number };

// New data and expired entries replace the slot. Between updates, each clock
// crosses its own second boundary, which need not coincide with a wall second.
function sameCard(previous: CardProps, next: CardProps): boolean {
  if (previous.slot !== next.slot || previous.config !== next.config) return false;
  const { participant, entry } = next.slot;
  if (!entry || !participant?.clock || participant.dataState !== 'live') return true;
  const before = clockDisplay(participant.clock, entry, previous.now);
  const after = clockDisplay(participant.clock, entry, next.now);
  return before?.value === after?.value && before?.confirmed === after?.confirmed && before?.label === after?.label;
}

export const TargetCard = memo(function TargetCard({ slot, config, now }: CardProps) {
  const { participant, entry, selection } = slot;
  const ranking = entry?.snapshot.ranking ?? null;
  // Ticks can make the receipt stale without changing any score, position or rank.
  const summary = useMemo(
    () => participant && targetSummary(participant, config, ranking),
    [participant, config, ranking],
  );
  if (!participant || !entry || !summary) return <ReservedTarget slot={slot} />;

  const participantEntry: SnapshotEntry =
    entry.state === 'live' && participant.dataState !== 'live' ? { ...entry, state: participant.dataState } : entry;
  const { definition } = entry.snapshot;
  const { shots, latest, stageTotal, seriesTotal, rankingRow } = summary;
  const labels = modeLabels[participant.mode];
  const name = participant.name || selection.label || participant.laneName;
  return (
    <article className={`athlete-card mode-${participant.mode}`}>
      <div className="athlete-heading">
        <div>
          <span className="eyebrow">
            {participant.laneName} <span className="mode-label">{labels.mode}</span>
          </span>
          <h2 title={name}>{name}</h2>
          <p className="affiliation">{participant.affiliation || ' '}</p>
        </div>
        <div className="athlete-total">
          <strong>{scoreText(participant.total, definition)}</strong>
          <span>
            {participant.total === null ? 'Total' : 'Match total'} · {participant.shotCount ?? '—'}{' '}
            {participant.shotCount === 1 ? 'shot' : 'shots'}
          </span>
        </div>
      </div>
      <div className="athlete-target">
        <Target definition={definition} shots={shots} zoom={config.zoom} />
        <div className="shot-summary">
          <span className="eyebrow">Latest shot</span>
          <strong>{scoreText(latest?.score, definition)}</strong>
          <span>{latest ? `Shot ${latest.sequence}` : 'No shots'}</span>
          {latest?.corrected && <span className="correction">Corrected</span>}
          {latest && !latest.recorded && <span>Not recorded</span>}
          <Clock clock={participant.clock} entry={participantEntry} now={now} />
        </div>
      </div>
      <div className="series-details">
        <div>
          <span>
            {participant.mode !== 'match' && 'Match · '}
            {definition.stages[participant.currentStage]?.name || `Stage ${participant.currentStage + 1}`} sum
          </span>
          <strong>{scoreText(stageTotal, definition)}</strong>
        </div>
        <div>
          <span>
            {labels.series} {participant.currentSeries + 1}
          </span>
          <strong>{scoreText(seriesTotal, definition)}</strong>
        </div>
        <div>
          <span>State</span>
          <strong>{participant.status || '—'}</strong>
        </div>
        {rankingRow && (
          <div>
            <span>Rank</span>
            <strong>
              {rankingRow.rank ?? '—'} {rankingRow.classification}
            </strong>
          </div>
        )}
      </div>
      <RecentScores definition={definition} shots={shots} />
      <div className="athlete-footer">
        <span>{selection.label || entry.snapshot.label}</span>
        <span>
          {stateLabel[participantEntry.state]}
          {!participant.historyComplete && ' · Partial history'}
        </span>
      </div>
    </article>
  );
}, sameCard);
