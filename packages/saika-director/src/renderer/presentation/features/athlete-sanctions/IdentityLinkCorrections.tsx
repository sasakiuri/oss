import { useState } from 'react';

import type { AthleteSanctionWorkspaceDto } from '@/shared/ipc/contracts';
import { Button } from '../shared/common/Button';
import type { AthleteSanctionCommands } from './athleteSanctionTypes';
import { Field } from './Field';
import { sanctionInputClass, sanctionSectionClass } from './sanctionFormClasses';

interface Props {
  workspace: AthleteSanctionWorkspaceDto;
  officialName: string;
  busy: boolean;
  linkParticipant: AthleteSanctionCommands['linkParticipant'];
}

export function IdentityLinkCorrections({ workspace, officialName, busy, linkParticipant }: Props) {
  const [editing, setEditing] = useState(false);
  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [reason, setReason] = useState('');
  const corrections = workspace.linkHistory.filter((link) => link.correctsLinkId);
  const sources = new Map(workspace.linkHistory.map((link) => [link.id, link]));
  const identities = new Map(workspace.identities.map((person) => [person.id, person]));
  const entries = new Map(workspace.participantEntries.map((entry) => [entry.participantId, entry]));
  const current = workspace.activeLinks.filter((link) => entries.has(link.participantId));
  const source = current.find((link) => link.id === sourceId);
  const target = identities.get(targetId);
  const label = (id: string) => {
    const person = identities.get(id);
    return [person?.displayName, person?.issfId, id].filter(Boolean).join(' · ');
  };

  function close() {
    setEditing(false);
    setSourceId('');
    setTargetId('');
    setReason('');
  }

  async function save() {
    if (!source || !target || source.athleteIdentityId === target.id || !reason.trim() || !officialName.trim()) return;
    if (
      await linkParticipant({
        participantId: source.participantId,
        athleteIdentityId: target.id,
        correctsLinkId: source.id,
        linkBasis: 'MANUAL',
        statement: reason.trim(),
        officialName: officialName.trim(),
      })
    )
      close();
  }

  return (
    <>
      {workspace.identities.length > 1 &&
        current.length > 0 &&
        (editing ? (
          <div className={sanctionSectionClass}>
            <fieldset disabled={busy} className="grid gap-2">
              <Field label="Event entry to correct">
                <select
                  className={sanctionInputClass}
                  value={sourceId}
                  onChange={(event) => {
                    setSourceId(event.target.value);
                    setTargetId('');
                  }}
                >
                  <option value="">Select an entry</option>
                  {current.map((link) => {
                    const entry = entries.get(link.participantId)!;
                    return (
                      <option key={link.id} value={link.id}>
                        {entry.playerName} · {entry.eventName} · {entry.participantId}
                      </option>
                    );
                  })}
                </select>
              </Field>
              {source && <p className="break-words text-xs">Current identity · {label(source.athleteIdentityId)}</p>}
              <Field label="Correct identity">
                <select
                  className={sanctionInputClass}
                  disabled={!source}
                  value={targetId}
                  onChange={(event) => setTargetId(event.target.value)}
                >
                  <option value="">Select the verified identity</option>
                  {workspace.identities
                    .filter((person) => person.id !== source?.athleteIdentityId)
                    .map((person) => (
                      <option key={person.id} value={person.id}>
                        {label(person.id)}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label="Correction reason and source">
                <input
                  className={sanctionInputClass}
                  value={reason}
                  maxLength={2000}
                  onChange={(event) => setReason(event.target.value)}
                />
              </Field>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  disabled={busy || !source || !target || !officialName.trim() || !reason.trim()}
                  onClick={() => void save()}
                >
                  Save correction
                </Button>
                <Button size="sm" variant="secondary" disabled={busy} onClick={close}>
                  Cancel
                </Button>
              </div>
            </fieldset>
          </div>
        ) : (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(true)}>
            Correct identity link
          </Button>
        ))}
      {corrections.length > 0 && (
        <details className={sanctionSectionClass}>
          <summary className="cursor-pointer text-xs font-semibold">Identity link corrections</summary>
          <ul className="divide-y divide-vscode-border">
            {corrections.map((link) => {
              const old = sources.get(link.correctsLinkId!);
              return (
                <li key={link.id} className="space-y-1 break-words py-2 text-xs">
                  <p>
                    {link.playerNameSnapshot} · {link.eventNameSnapshot} · {link.participantId}
                  </p>
                  <p>Previous identity · {old ? label(old.athleteIdentityId) : 'Unavailable'}</p>
                  <p>Corrected identity · {label(link.athleteIdentityId)}</p>
                  <p>{link.statement}</p>
                  <p>
                    {link.officialName} · {link.recordedAt}
                  </p>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </>
  );
}
