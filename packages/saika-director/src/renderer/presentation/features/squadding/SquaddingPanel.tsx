import { useState } from 'react';
import { Dices, RefreshCw, ShieldCheck } from 'lucide-react';

import { Button } from '../shared/common/Button';
import { mutedLabelClass, smallInputClass } from '@/renderer/presentation/features/shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { useSquadding } from './useSquadding';

interface SquaddingPanelProps {
  eventId: string;
  competitionTypeId: string;
  relayCount: number;
  firingPointCount: number;
  onApplied: () => Promise<void>;
}

export function SquaddingPanel({
  eventId,
  competitionTypeId,
  relayCount,
  firingPointCount,
  onApplied,
}: SquaddingPanelProps) {
  const [seed, setSeed] = useState<string>(() => crypto.randomUUID());
  const [firstFiringPoint, setFirstFiringPoint] = useState(1);
  const [statusSectionPolicy, setStatusSectionPolicy] = useState<'OFF' | 'END_OF_RELAY'>('OFF');
  const [officialName, setOfficialName] = useState('');
  const [statement, setStatement] = useState('Range constraints and draw evidence reviewed');
  const { draws, selected, setSelectedId, busy, error, load, commands } = useSquadding({
    eventId,
    competitionTypeId,
    relayCount,
    firingPointCount,
    onApplied,
  });
  const draft = { seed, firstFiringPoint, statusSectionPolicy, officialName, statement };

  const ready = Boolean(officialName.trim() && statement.trim());
  return (
    <section className="space-y-3 rounded border border-vscode-border bg-vscode-bg p-3">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-2 text-[13px] font-semibold text-vscode-text">
            <Dices size={15} aria-hidden="true" /> ISSF computer draw
          </h4>
          <p className="mt-1 text-xs text-vscode-text-muted">
            Seeded draw · ISSF 6.6.6 / 6.18.2.2 · Technical Delegate approval is separate from application.
          </p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => void load()} disabled={busy}>
          <RefreshCw size={13} aria-hidden="true" /> Refresh
        </Button>
      </header>

      {error && <InlineError>{error}</InlineError>}
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <label className={mutedLabelClass}>
          Seed
          <div className="mt-1 flex gap-1">
            <input className={smallInputClass} value={seed} onChange={(event) => setSeed(event.target.value)} />
            <Button size="sm" variant="secondary" onClick={() => setSeed(crypto.randomUUID())}>
              New
            </Button>
          </div>
        </label>
        <label className={mutedLabelClass}>
          First firing point
          <input
            className={smallInputClass}
            type="number"
            min={1}
            value={firstFiringPoint}
            onChange={(event) => setFirstFiringPoint(Number(event.target.value))}
          />
        </label>
        <label className={mutedLabelClass}>
          MQS/RPO/OOC section
          <select
            className={smallInputClass}
            value={statusSectionPolicy}
            onChange={(event) => setStatusSectionPolicy(event.target.value as 'OFF' | 'END_OF_RELAY')}
          >
            <option value="OFF">No dedicated section</option>
            <option value="END_OF_RELAY">End of each relay</option>
          </select>
        </label>
        <label className={mutedLabelClass}>
          Official / operator
          <input
            className={smallInputClass}
            value={officialName}
            onChange={(event) => setOfficialName(event.target.value)}
          />
        </label>
      </div>
      <label className={mutedLabelClass}>
        Audit statement
        <input className={smallInputClass} value={statement} onChange={(event) => setStatement(event.target.value)} />
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={() => void commands.createDraw(draft)}
          disabled={busy || !officialName.trim() || !seed.trim()}
        >
          <Dices size={13} aria-hidden="true" /> Draw {relayCount} relay(s) × {firingPointCount} points
        </Button>
        {draws.length > 0 && (
          <select
            aria-label="Stored squadding draw"
            className="min-h-8 rounded border border-vscode-border bg-vscode-input px-2 text-xs text-vscode-text"
            value={selected?.id ?? ''}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            {draws.map((draw) => (
              <option key={draw.id} value={draw.id}>
                {draw.seed} · {new Date(draw.createdAt).toLocaleString()}
              </option>
            ))}
          </select>
        )}
      </div>

      {selected && (
        <div className="space-y-2 border-t border-vscode-border pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-vscode-text-muted">
            <span>{selected.assignments.length} assignments</span>
            <span>hash {selected.outputHash.slice(0, 12)}</span>
            <span>{selected.stale ? 'STALE' : 'entry snapshot current'}</span>
            <span>{selected.approval ? `approved by ${selected.approval.officialName}` : 'approval pending'}</span>
            <span>{selected.application ? `applied by ${selected.application.officialName}` : 'not applied'}</span>
            {selected.voidEntry && <span className="text-vscode-error">void</span>}
          </div>
          <ul className="space-y-0.5 text-vscode-text-muted">
            {selected.findings.map((finding) => (
              <li key={finding.code} className={finding.severity === 'WARNING' ? 'text-vscode-warning' : ''}>
                {finding.ruleReference} · {finding.message}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            {!selected.approval && !selected.voidEntry && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void commands.approve(draft)}
                disabled={busy || !ready || selected.stale}
              >
                <ShieldCheck size={13} aria-hidden="true" /> TD approve
              </Button>
            )}
            {selected.approval && !selected.application && !selected.voidEntry && (
              <Button size="sm" onClick={() => void commands.apply(draft)} disabled={busy || !ready || selected.stale}>
                Apply approved draw
              </Button>
            )}
            {!selected.application && !selected.voidEntry && (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void commands.voidDraw(draft)}
                disabled={busy || !ready}
              >
                Void
              </Button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
