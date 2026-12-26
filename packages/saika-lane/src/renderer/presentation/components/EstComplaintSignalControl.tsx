// SPDX-License-Identifier: Apache-2.0

import { findEstComplaintProcedure, missingShotComplaintGuidance } from '@sasakiuri/saika-rules';
import { CheckCircle2, MonitorX } from 'lucide-react';

import type { DeclareEstComplaintInput } from '@/shared/ipc/contracts';
import { mqttContract } from '@/shared/ipc/contracts/mqtt.contract';

import { Button } from './common/Button';
import { Modal } from './common/Modal';
import type { IncidentReportDialogProps } from './IncidentReportDialogProps';
import { IncidentSnapshot, IncidentMessage, StoredOnLaneNotice } from './IncidentSignalParts';
import { useEstComplaintSignalControl } from './useEstComplaintSignalControl';

const issueSchema = mqttContract.procedures.declareEstComplaint.input.shape.issue;
const issueLabels: Record<DeclareEstComplaintInput['issue'], string> = {
  SHOT_VALUE: 'Displayed shot value',
  SHOT_NOT_REGISTERED: 'Shot missing or unexpected zero',
  TARGET_FAILURE: 'Target failure',
  TARGET_MEDIA_ADVANCE: 'Paper or rubber strip advance',
  OTHER: 'Other EST issue',
};
const issues = issueSchema.options.map((value) => ({ value, label: issueLabels[value] }));

export function EstComplaintSignalControl({ isOpen, onClose, onActiveChange }: IncidentReportDialogProps) {
  const {
    active,
    message,
    setMessage,
    mqttConnected,
    busy,
    error,
    clear,
    issue,
    setIssue,
    preview,
    previewUnavailable,
    raiseComplaint,
  } = useEstComplaintSignalControl({ isOpen, onActiveChange });

  const snapshot = active?.context;
  const issueLabel = issues.find((item) => item.value === active?.issue)?.label ?? active?.issue;
  const displayedIssue = active ? active.issue : issue;
  const displayedContext = active ? snapshot : preview;
  const procedure = displayedContext?.missingShotProcedure;
  const ruleProcedure =
    displayedContext &&
    displayedIssue &&
    findEstComplaintProcedure(displayedContext.rules, displayedContext.phase, displayedIssue);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Electronic target complaint" className="max-w-xl">
      {ruleProcedure && (
        <p className="mb-4 rounded border border-cyan-500 bg-cyan-950/40 p-3 text-sm text-cyan-100" role="status">
          {ruleProcedure.athleteGuidance} ({ruleProcedure.ruleReference})
        </p>
      )}
      {!ruleProcedure && displayedIssue === 'SHOT_NOT_REGISTERED' && procedure && (
        <p className="mb-4 rounded border border-cyan-500 bg-cyan-950/40 p-3 text-sm text-cyan-100" role="status">
          ISSF {procedure.ruleReference}: {missingShotComplaintGuidance(procedure)}
        </p>
      )}
      {!active && previewUnavailable && (
        <p className="mb-4 text-sm text-amber-300">
          The current event procedure is unavailable. Confirm the procedure with the Range Officer.
        </p>
      )}
      {active ? (
        <div className="space-y-4">
          <div className="rounded border border-cyan-500 bg-cyan-950/40 p-4" role="status" aria-live="assertive">
            <p className="font-semibold text-cyan-100">{issueLabel}</p>
            {snapshot && <IncidentSnapshot snapshot={snapshot} lastShot={snapshot.lastShot} />}
            {active.message && <p className="mt-3 text-sm text-zinc-100">{active.message}</p>}
            {active.signalledAt && (
              <p className="mt-2 text-xs text-zinc-400">Raised {new Date(active.signalledAt).toLocaleString()}</p>
            )}
          </div>
          {!mqttConnected && <StoredOnLaneNotice />}
          <p className="rounded border border-amber-500 bg-amber-950/40 p-3 text-sm text-amber-100">
            Follow range commands, including STOP and UNLOAD. This signal does not decide whether the complaint is
            timely or valid and does not change a score or timer.
          </p>
          <div className="flex justify-end">
            <Button variant="secondary" disabled={busy} onClick={() => void clear()}>
              <CheckCircle2 className="mr-2 inline" size={18} />
              {busy ? 'Clearing…' : 'Clear after official acknowledgement'}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="rounded border border-cyan-500 bg-cyan-950/40 p-3 text-sm text-cyan-100">
            Follow the applicable complaint procedure. Saika will capture the current athlete, competition position,
            shot count, and latest recorded shot for official review.
          </p>
          <label className="block text-sm font-medium text-zinc-200">
            Complaint
            <select
              className="mt-1 w-full rounded border border-zinc-600 bg-zinc-800 px-3 py-2 text-white"
              value={issue}
              onChange={(event) => setIssue(issueSchema.parse(event.target.value))}
            >
              {issues.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <IncidentMessage label="Observation (optional)" message={message} onChange={setMessage} />
          <p className="text-sm text-zinc-300">
            This observation is not a Jury decision and does not change a score, stop firing, or alter the timer.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void raiseComplaint()}>
              <MonitorX className="mr-2 inline" size={18} /> {busy ? 'Raising…' : 'Raise EST complaint'}
            </Button>
          </div>
        </div>
      )}
      {error && <p className="mt-4 text-sm text-red-400">{error}</p>}
    </Modal>
  );
}
