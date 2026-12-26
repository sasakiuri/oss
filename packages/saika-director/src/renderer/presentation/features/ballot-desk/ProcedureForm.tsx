// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { caseRelations, type ProcedureView } from '@/shared/ipc/contracts/caseProcedure.schema';

import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';
import { blockInputClass } from '../shared/common/formClasses';
import { formFields, type ProcedureFields, type ProcedureOperation } from './procedureActions';

function RoutingFields({ record }: { record: ProcedureView }) {
  const { routePolicyIds, hearingPolicies, externalProcedures } = record.deskActions;
  const [selected, select] = useState(routePolicyIds.length === 1 ? routePolicyIds[0] : '');
  const hearing = hearingPolicies?.find((p) => p.policyId === selected);
  const label =
    record.caseKind === 'APPEAL'
      ? record.deskActions.appealMeritsHandoff
        ? 'Merits authority policy'
        : 'Admissibility authority policy'
      : hearingPolicies?.length
        ? 'Adopted case procedure'
        : 'Adopted external procedure';
  return (
    <>
      <Field label={label}>
        <select
          className={blockInputClass}
          name="policy"
          value={selected}
          onChange={(event) => select(event.target.value)}
          required
        >
          {routePolicyIds.length > 1 && <option value="">Select a procedure</option>}
          {routePolicyIds.map((id) => {
            const roles = hearingPolicies?.find((p) => p.policyId === id)?.authorityRoles;
            const authorities = externalProcedures?.find((p) => p.policyId === id)?.referralAuthorities;
            const names = roles ?? authorities;
            return (
              <option key={id} value={id}>
                {names ? names.join(', ') + ' · ' + id : id}
              </option>
            );
          })}
        </select>
      </Field>
      {externalProcedures?.some((policy) => policy.policyId === selected) && (
        <p>
          Keep the original filing and refer the request to the designated office. Leave the remedy pending until the
          office responds. Use the original receipt to compare any copies it returns.
        </p>
      )}
      {hearing && (
        <div key={selected}>
          <p>
            {record.caseKind} · {hearing.method} · Policy revision {hearing.policyPin.policyRevision}
          </p>
          <Field label="Admissibility finding">
            <select className={blockInputClass} name="admission" defaultValue="UNDECIDED">
              <option value="UNDECIDED">Leave undecided</option>
              <option value="ADMISSIBLE">Admit for hearing</option>
            </select>
          </Field>
        </div>
      )}
    </>
  );
}

/** The fields of one operation. Submitting it hands the entered fields to the review; under review it is read-only. */
export function ProcedureForm({
  record,
  operation,
  reviewing,
  onPrepare,
}: {
  record: ProcedureView;
  operation: ProcedureOperation;
  reviewing: boolean;
  onPrepare: (fields: ProcedureFields) => void;
}) {
  const actions = record.deskActions;
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        onPrepare(formFields(new FormData(event.currentTarget)));
      }}
    >
      <fieldset disabled={reviewing} className="space-y-2">
        {operation === 'RouteCase' && <RoutingFields record={record} />}
        {operation === 'LinkCases' && (
          <>
            <Field label="Relation">
              <select name="relation" className={blockInputClass}>
                {caseRelations.map((r) => (
                  <option key={r} value={r}>
                    {r.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Related case IDs">
              <textarea className={blockInputClass} required name="others" />
            </Field>
          </>
        )}
        {operation === 'ReferToExternalAuthority' && (
          <>
            <Field label="Receiving authority">
              <select className={blockInputClass} name="authority">
                {actions.referralAuthorities.map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </Field>
            <Field label="Referral evidence (kind and digest per line)">
              <textarea name="materials" className={blockInputClass} />
            </Field>
          </>
        )}
        {operation === 'CloseProcedureCase' && actions.canCloseHandover && (
          <>
            <Field label="Closure">
              <select name="closure" className={blockInputClass}>
                <option value="CLOSED_UNRESOLVED">Closed with outstanding work</option>
                {actions.canCloseAfterReferral !== false && <option value="REFERRED">Closed after referral</option>}
              </select>
            </Field>
            <Field label="Receiving person's ID">
              <input required name="person" className={blockInputClass} />
            </Field>
            <Field label="Next action">
              <textarea required name="nextAction" maxLength={2000} className={blockInputClass} />
            </Field>
            <Field label="Outstanding obligations (one per line)">
              <textarea
                required={actions.canCloseAfterReferral === false}
                name="outstanding"
                className={blockInputClass}
              />
            </Field>
            <Field label="Acceptance evidence (kind and digest per line)">
              <textarea required name="acceptance" className={blockInputClass} />
            </Field>
            <Field label="Notification evidence (kind and digest per line)">
              <textarea required name="notification" className={blockInputClass} />
            </Field>
          </>
        )}
        <Field label="Reason">
          <textarea className={blockInputClass} name="reason" maxLength={2000} required />
        </Field>
      </fieldset>
      {!reviewing && <Button type="submit">Review operation</Button>}
    </form>
  );
}
