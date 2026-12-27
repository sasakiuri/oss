// SPDX-License-Identifier: Apache-2.0
import { useState, type ReactNode } from 'react';
import { CaseField, caseInputClass } from '../shared/cases/CaseFields';

interface OfficialDecision {
  statement: string;
  officialName: string;
  incidentReportReference: string;
  ruleReference: string;
}

export function useOfficialDecision(ruleReference: string) {
  return useState<OfficialDecision>({ statement: '', officialName: '', incidentReportReference: '', ruleReference });
}

/** Keep the recommendation-specific controls in the same grid as the official and report reference. */
export function OfficialDecisionFields({
  children,
  value,
  onChange,
  statementRows,
}: {
  children: ReactNode;
  value: OfficialDecision;
  onChange: (value: OfficialDecision) => void;
  statementRows: number;
}) {
  return (
    <>
      <div className="grid gap-3 md:grid-cols-2">
        {children}
        <CaseField label="Range Incident Report reference">
          <input
            required
            value={value.incidentReportReference}
            onChange={(event) => onChange({ ...value, incidentReportReference: event.target.value })}
            className={caseInputClass}
          />
        </CaseField>
        <CaseField label="Official name">
          <input
            required
            value={value.officialName}
            onChange={(event) => onChange({ ...value, officialName: event.target.value })}
            className={caseInputClass}
          />
        </CaseField>
      </div>
      <CaseField label="Rule reference">
        <input
          required
          value={value.ruleReference}
          onChange={(event) => onChange({ ...value, ruleReference: event.target.value })}
          className={caseInputClass}
        />
      </CaseField>
      <CaseField label="Decision statement">
        <textarea
          required
          rows={statementRows}
          value={value.statement}
          onChange={(event) => onChange({ ...value, statement: event.target.value })}
          className={caseInputClass}
        />
      </CaseField>
    </>
  );
}
