// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Conflict declarations of appointed officials and their resolution.
import { containsScope } from '../../procedure-validation.mjs';
import { requireValue, resourceRef } from '../../wire.mjs';

import { changeCase } from './procedure-case.mjs';
import { activeAppointment, officialAppointments } from './procedure-mandates.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/**
 * RecordConflictDeclaration and ResolveConflictDeclaration.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'RecordConflictDeclaration'|'ResolveConflictDeclaration'>} c
 */
export function conflictDeclaration(store, c) {
  const { w, actor, x, op, commandId, id, ctx, save, get } = c;
  const { current, policy } = ctx;
  for (const ref of x.evidenceRefs) store.blobs.content(w, actor.principalId, ref.digest, current.scope);
  if (op === 'RecordConflictDeclaration') {
    const appointment = officialAppointments(store, w, current.scope, x.appointmentId)[0];
    requireValue(appointment && containsScope(appointment.scope, current.scope), 'APPOINTMENT_MISSING');
    requireValue(
      appointment.personId === actor.personId ||
        officialAppointments(store, w, current.scope).some(
          (a) =>
            a.role === 'CLERK' &&
            a.personId === actor.personId &&
            activeAppointment(store, a, current.scope) &&
            a.eligibleFunctions.includes(op),
        ),
      'DECLARATION_MANDATE_REQUIRED',
      403,
    );
    save('conflicts', commandId, 1, { ...x, personId: appointment.personId, generation: appointment.generation });
  } else {
    const declaration = get('conflicts', x.declarationId);
    requireValue(
      declaration.personId !== actor.personId && x.authorityPolicyId === policy.policyId && x.evidenceRefs.length,
      'CONFLICT_RESOLUTION_DENIED',
    );
    save('conflict-resolutions', x.declarationId, 1, x);
  }
  changeCase(store, w, current, {}, { commandId, op, ...x });
  return resourceRef('cases', id);
}
