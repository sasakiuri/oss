import { useState } from 'react';
import { rosterDispositionRequiresDecision } from '@/shared/ipc/contracts/adjudicationCases.contract';
import { FiledRosterReview } from './FiledRosterReview';
import { TeamRosterRequestEvidence } from '../shared/cases/TeamRosterRequestEvidence';

import type { AdjudicationCaseDto } from '@/shared/ipc/contracts';

import { useEntryTypeSelection } from '../shared/cases/useEntryTypeSelection';
import { Button } from '../shared/common/Button';
import { paddedInputClass } from '../shared/common/formClasses';

import type { ArtifactCandidate } from './artifactCandidates';
import type { AdjudicationCaseCommands } from './useAdjudicationCases';

/**
 * The selected case file with its links, history and entry form. The panel does not key it by case, so the official
 * name, statement and choices stay when another case is selected.
 */
export function AdjudicationCaseDetail({
  value,
  candidates,
  saving,
  commands,
}: {
  value: AdjudicationCaseDto;
  candidates: readonly ArtifactCandidate[];
  saving: boolean;
  commands: AdjudicationCaseCommands;
}) {
  const [officialName, setOfficialName] = useState('');
  const [statement, setStatement] = useState('');
  const [ruleReference, setRuleReference] = useState('');
  const entryTypes = availableEntryTypes(value.status).filter(
    (type) => !value.rosterRequest || !rosterDispositionRequiresDecision(type),
  );
  const [entryType, setEntryType] = useEntryTypeSelection(entryTypes, 'NOTE');
  const [candidateKey, setCandidateKey] = useState('');
  const availableCandidates = candidates.filter(
    (candidate) =>
      !value.links.some((link) => link.artifactType === candidate.type && link.artifactId === candidate.id),
  );
  const selectedCandidate = availableCandidates.find((candidate) => candidate.key === candidateKey);

  /** Clears the statement and rule reference once a command succeeded. */
  const clearDraft = (saved: boolean) => {
    if (!saved) return;
    setStatement('');
    setRuleReference('');
  };

  return (
    <div className="space-y-4 rounded-[3px] border border-vscode-border p-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-vscode-text">{value.subject}</h3>
          <span className="text-xs text-vscode-text-muted">
            {value.rosterRequest && 'Local case history · '}
            {value.status}
          </span>
        </div>
        <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-vscode-text-muted">{value.summary}</p>
        {value.rosterRequest && (
          <section aria-label="Filed team roster request" className="mt-3 space-y-2 text-xs">
            <p>Applicant · {value.rosterRequest.request.applicant}</p>
            <p>
              Received by {value.openedBy} · {new Date(value.openedAt).toLocaleString()}
            </p>
            <p>Recorded · {new Date(value.rosterRequest.recordedAt).toLocaleString()}</p>
            <p>
              Applicable deadline ·{' '}
              {value.rosterRequest.request.deadlineAt
                ? new Date(value.rosterRequest.request.deadlineAt).toLocaleString()
                : 'Unconfirmed'}
            </p>
            <p>Adopted rule · {value.rosterRequest.request.ruleReference ?? 'Unconfirmed'}</p>
            <p>Authority · {value.rosterRequest.request.authorityReference ?? 'Unconfirmed'}</p>
            <TeamRosterRequestEvidence basis={value.rosterRequest.basis} />
            <FiledRosterReview key={value.id} caseId={value.id} />
          </section>
        )}
      </div>

      <section>
        <p className="text-xs font-semibold text-vscode-text">Linked official records</p>
        <div className="mt-2 space-y-2">
          {value.links.length === 0 && <p className="text-xs text-vscode-text-muted">No artifacts linked.</p>}
          {value.links.map((link) => (
            <div
              key={link.id}
              className="flex items-start justify-between gap-3 rounded-[3px] border border-vscode-border p-2"
            >
              <div className="min-w-0 text-xs">
                <p className="truncate font-medium text-vscode-text">{link.labelSnapshot}</p>
                <p className="text-vscode-text-muted">
                  {link.artifactType} · {link.relation} · {link.statement}
                </p>
              </div>
              {value.status !== 'CLOSED' && value.status !== 'VOID' && (
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={saving || !officialName.trim() || !statement.trim()}
                  onClick={() =>
                    void commands
                      .unlinkArtifact({ caseId: value.id, linkId: link.id, statement, officialName })
                      .then(clearDraft)
                  }
                >
                  Unlink
                </Button>
              )}
            </div>
          ))}
        </div>
        {value.status !== 'CLOSED' && value.status !== 'VOID' && (
          <div className="mt-2 flex flex-wrap gap-2">
            <select
              value={candidateKey}
              onChange={(event) => setCandidateKey(event.target.value)}
              className={`${paddedInputClass} flex-1`}
            >
              <option value="">Select an official record</option>
              {availableCandidates.map((candidate) => (
                <option key={candidate.key} value={candidate.key}>
                  {candidate.label}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="secondary"
              disabled={saving || !selectedCandidate || !officialName.trim() || !statement.trim()}
              onClick={() => {
                if (!selectedCandidate) return;
                void commands
                  .linkArtifact({
                    caseId: value.id,
                    artifactType: selectedCandidate.type,
                    artifactId: selectedCandidate.id,
                    relation: selectedCandidate.relation,
                    labelSnapshot: selectedCandidate.label,
                    statement,
                    officialName,
                  })
                  .then((saved) => {
                    clearDraft(saved);
                    if (saved) setCandidateKey('');
                  });
              }}
            >
              Link record
            </Button>
          </div>
        )}
      </section>

      <section>
        <p className="text-xs font-semibold text-vscode-text">Case history</p>
        <div className="mt-2 space-y-1 text-xs text-vscode-text-muted">
          {value.entries.length === 0 && <p>No appended entries.</p>}
          {value.entries.map((entry) => (
            <p key={entry.id}>
              {entry.type} · {entry.statement} · {entry.officialName} · {new Date(entry.occurredAt).toLocaleString()}
            </p>
          ))}
        </div>
      </section>

      <div className="grid gap-2 md:grid-cols-2">
        <input
          className={paddedInputClass}
          placeholder="Official name"
          value={officialName}
          onChange={(event) => setOfficialName(event.target.value)}
        />
        <input
          className={paddedInputClass}
          placeholder="Statement / link reason"
          value={statement}
          onChange={(event) => setStatement(event.target.value)}
        />
        <select
          value={entryType}
          onChange={(event) => setEntryType(event.target.value as typeof entryType)}
          className={paddedInputClass}
        >
          {entryTypes.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
        <input
          className={paddedInputClass}
          placeholder="Rule reference (optional)"
          value={ruleReference}
          onChange={(event) => setRuleReference(event.target.value)}
        />
      </div>
      <Button
        size="sm"
        disabled={saving || value.status === 'VOID' || !officialName.trim() || !statement.trim()}
        onClick={() =>
          void commands
            .appendEntry({
              caseId: value.id,
              type: entryType,
              statement,
              officialName,
              ...(ruleReference.trim() ? { ruleReference } : {}),
            })
            .then(clearDraft)
        }
      >
        Append case entry
      </Button>
    </div>
  );
}

function availableEntryTypes(status: AdjudicationCaseDto['status']): AdjudicationCaseDto['entries'][number]['type'][] {
  if (status === 'VOID') return ['NOTE'];
  if (status === 'CLOSED') return ['NOTE', 'REOPENED'];
  if (status === 'RESOLVED') return ['NOTE', 'CLOSED', 'REOPENED', 'VOID'];
  if (status === 'REFERRED') return ['NOTE', 'RESOLVED', 'VOID'];
  return ['NOTE', 'REFERRED', 'RESOLVED', 'VOID'];
}
