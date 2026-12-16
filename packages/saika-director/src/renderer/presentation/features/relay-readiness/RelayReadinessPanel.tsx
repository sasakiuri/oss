import { CheckCircle2, ClipboardCheck, RefreshCw, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';

import type { RelayStartSettingsDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { blockInputClass } from '@/renderer/presentation/features/shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { shortLaneId } from '../shared/lanes/laneLabels';

import { readinessItemKey, useRelayReadiness } from './useRelayReadiness';

interface RelayReadinessPanelProps {
  competitionId: string;
  relayNumber: number;
  phase: 'SIGHTING' | 'MATCH';
  lanes: readonly { laneId: string; label: string }[];
  /** Another panel changed the start settings, such as an applied operational profile: a new value reloads them. */
  refreshSignal?: number;
}

export function RelayReadinessPanel({
  competitionId,
  relayNumber,
  phase: suggestedPhase,
  lanes,
  refreshSignal,
}: RelayReadinessPanelProps) {
  const [phase, setPhase] = useState(suggestedPhase);
  useEffect(() => setPhase(suggestedPhase), [suggestedPhase]);
  const { startSettings, mode, setMode, assessment, savingKey, error, load, saveStartSettings, record } =
    useRelayReadiness(competitionId, relayNumber, phase, lanes, refreshSignal);
  const [officialName, setOfficialName] = useState('');
  const [statement, setStatement] = useState('Operational readiness checked');

  return (
    <div className="space-y-3">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ClipboardCheck size={17} aria-hidden="true" />
            <h2 className="text-sm font-semibold text-vscode-text">Relay readiness · {phase}</h2>
          </div>
          <p className="mt-1 text-xs text-vscode-text-muted">
            Relay {relayNumber} · policy {assessment?.mode ?? '…'} ·{' '}
            {assessment?.ready ? 'ready' : 'checks outstanding'}
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void load()}>
          <RefreshCw size={13} /> Refresh
        </Button>
      </header>
      {error && <InlineError>{error}</InlineError>}
      <label className="block text-xs text-vscode-text-muted">
        Check target mode
        <select
          className={blockInputClass}
          value={phase}
          disabled={savingKey !== null}
          onChange={(event) => setPhase(event.target.value as 'SIGHTING' | 'MATCH')}
        >
          <option value="SIGHTING">Sighting</option>
          <option value="MATCH">Match</option>
        </select>
      </label>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-vscode-text-muted">
          Relay start checks
          <select
            className={blockInputClass}
            value={mode}
            disabled={!startSettings || savingKey !== null}
            onChange={(event) => setMode(event.target.value as RelayStartSettingsDto['mode'])}
          >
            <option value="ADVISORY">Advisory</option>
            <option value="REQUIRED">Required</option>
            <option value="DISABLED">Disabled</option>
          </select>
        </label>
        <Button
          size="sm"
          variant="secondary"
          disabled={!startSettings || savingKey !== null}
          onClick={() => void saveStartSettings()}
        >
          Apply start checks to relay {relayNumber}
        </Button>
      </div>
      {startSettings && (
        <p className="text-xs text-vscode-text-muted">
          START uses relay {startSettings.relayNumber} in {startSettings.mode.toLowerCase()} mode for this competition.
          Required mode checks every participating Lane before sighting and match start, including Final scripts.
        </p>
      )}
      <div className="grid gap-2 md:grid-cols-2">
        <label className="text-xs text-vscode-text-muted">
          Official name
          <input
            className={blockInputClass}
            value={officialName}
            onChange={(event) => setOfficialName(event.target.value)}
          />
        </label>
        <label className="text-xs text-vscode-text-muted">
          Audit statement
          <input className={blockInputClass} value={statement} onChange={(event) => setStatement(event.target.value)} />
        </label>
      </div>
      <ul className="divide-y divide-vscode-border border-y border-vscode-border">
        {assessment?.items.map((item) => {
          const key = readinessItemKey(item);
          const label = item.laneId
            ? `${item.label} · ${lanes.find((lane) => lane.laneId === item.laneId)?.label ?? shortLaneId(item.laneId)}`
            : item.label;
          return (
            <li key={key} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
              <div>
                <p className="flex items-center gap-1.5 font-medium text-vscode-text">
                  {item.confirmed ? (
                    <CheckCircle2 size={14} className="text-vscode-success" />
                  ) : (
                    <XCircle size={14} className="text-vscode-warning" />
                  )}
                  {label}
                </p>
                <p className="mt-0.5 text-vscode-text-muted">
                  {item.ruleReference}
                  {!item.required ? ' · optional' : ''}
                  {item.latestEntry
                    ? ` · ${item.latestEntry.officialName} · ${new Date(item.latestEntry.recordedAt).toLocaleString()}`
                    : ''}
                </p>
              </div>
              <Button
                size="sm"
                variant={item.confirmed ? 'secondary' : 'primary'}
                disabled={savingKey !== null || !officialName.trim() || !statement.trim()}
                onClick={() => void record(item, item.confirmed ? 'REVOKED' : 'CONFIRMED', { officialName, statement })}
              >
                {savingKey === key ? 'Saving…' : item.confirmed ? 'Revoke' : 'Confirm'}
              </Button>
            </li>
          );
        })}
      </ul>
      {assessment?.mode === 'ADVISORY' && !assessment.ready && (
        <p className="text-xs text-vscode-warning">
          Advisory mode records missing checks without blocking START. Select Required to enforce this relay checklist.
        </p>
      )}
    </div>
  );
}
