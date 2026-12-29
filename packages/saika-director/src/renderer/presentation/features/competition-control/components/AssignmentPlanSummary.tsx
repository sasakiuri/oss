// SPDX-License-Identifier: Apache-2.0
import type { FiringPointAssignmentPlan } from '../assignmentPlanning';

function FiringPointWarning({ label, numbers }: { label: string; numbers: readonly number[] }) {
  if (numbers.length === 0) return null;
  return (
    <p className="text-vscode-warning">
      {label}: {numbers.map((point) => `firing point ${point}`).join(', ')}
    </p>
  );
}

export function AssignmentPlanSummary({ plan, forSetup }: { plan: FiringPointAssignmentPlan; forSetup: boolean }) {
  return (
    <>
      <p className="text-vscode-text">
        Relay {plan.relayNumber}: {plan.assignments.length}/{plan.totalAssignments}{' '}
        {forSetup ? 'firing points matched.' : 'assignments can be applied.'}
      </p>
      <p className="text-vscode-dimmed">Start numbers use the one-based participant-list order.</p>
      <FiringPointWarning label="Missing Lanes" numbers={plan.missingLaneFiringPointNumbers} />
      <FiringPointWarning label="Duplicate Lanes" numbers={plan.ambiguousLaneFiringPointNumbers} />
      <FiringPointWarning label="Duplicate assignments" numbers={plan.duplicateAssignmentFiringPointNumbers} />
      {plan.missingParticipantIds.length > 0 && (
        <p className="text-vscode-warning">Some assignments reference missing participants.</p>
      )}
    </>
  );
}
