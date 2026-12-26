// SPDX-License-Identifier: MIT
// @ts-check

import { readAction, runCli } from './app/cli.mjs';
import { checkEnrollment, openOfficeClient, readReviewedCommand, reviewedFor } from './client/office-client.mjs';
import { attachOriginal } from './client/office-upload.mjs';
import { hallReleaseOrder } from './records/procedures/office-hall-return.mjs';
import { validateRecord } from './wire.mjs';

/**
 * @typedef {object} Desk An opened office client and its checked capabilities.
 * @property {Awaited<ReturnType<typeof openOfficeClient>>} client
 * @property {any} caps
 */

/** The organizer's reviewed proposal command for the enrolled, active meet and workspace. */
async function reviewedProposal({ client, caps }, options) {
  const cmd = await readReviewedCommand(options.command);
  if (
    !reviewedFor(client, cmd, ['ProposeScheduleChange']) ||
    cmd.targetId !== cmd.payload.proposalId ||
    cmd.payload.affectedScope.meetId !== client.meetId ||
    caps.mode !== 'ACTIVE'
  )
    throw new Error('The proposal must address the enrolled meet and workspace.');
  return cmd;
}

/** The proposal as filed by this organizer. */
async function filedProposal({ client, caps }, proposalId) {
  const record = validateRecord(
    'ScheduleProposal',
    await client.exchange('resources/schedule-proposals/' + proposalId),
  );
  if (
    record.proposalId !== proposalId ||
    record.affectedScope.meetId !== client.meetId ||
    record.filing?.filedByPrincipalId !== client.principalId ||
    record.filing.filedByPersonId !== caps.personId
  )
    throw new Error('The returned filing does not belong to this organizer.');
  return record;
}

/** @type {Record<string, { options: string[], run: (desk: Desk, options: Record<string, string>) => Promise<any> }>} */
const actions = {
  attach: {
    options: ['enrollment', 'command', 'file'],
    async run(desk, options) {
      const { client, caps } = desk;
      const cmd = await reviewedProposal(desk, options);
      if (!['BeginBlobUpload', 'CompleteBlobUpload'].every((op) => caps.supportedCommands.includes(op)))
        throw new Error('Use the evidence enrollment for the organizer who will file this proposal.');
      return attachOriginal(client, options.file, cmd, cmd.payload.affectedScope, (source) => {
        if (
          source.expectedDigest !== cmd.payload.changeDigest &&
          !cmd.payload.evidenceRefs.some((r) => r.digest === source.expectedDigest)
        )
          throw new Error('This document is not cited by the reviewed proposal.');
        return { mediaType: 'application/octet-stream' };
      });
    },
  },
  file: {
    options: ['enrollment', 'command'],
    async run(desk, options) {
      const cmd = await reviewedProposal(desk, options);
      if (!desk.caps.supportedCommands.includes(cmd.operation)) throw new Error('An organizer enrollment is required.');
      await desk.client.command(cmd, 'schedule-proposals', cmd.targetId);
      return filedProposal(desk, cmd.targetId);
    },
  },
  show: {
    options: ['enrollment', 'proposal'],
    run: (desk, options) => filedProposal(desk, validateRecord('Id', options.proposal)),
  },
  collection: {
    options: ['enrollment', 'run'],
    async run({ client }, options) {
      const id = validateRecord('Id', options.run);
      const report = await client.exchange('resources/runs/' + id + '/collection');
      if (report.runId !== id) throw new Error('The returned collection report belongs to a different run.');
      return report;
    },
  },
  'hall-return': {
    options: ['enrollment', 'decision', 'effect'],
    async run({ client, caps }, options) {
      const id = validateRecord('Id', options.decision);
      const effectId = validateRecord('Id', options.effect);
      if (caps.mode !== 'ACTIVE' || !caps.supportedCommands.includes('RecordDecisionApplication'))
        throw new Error('Use the responsible procedure official’s enrollment.');
      const decision = validateRecord('DecisionRecord', await client.exchange('resources/decisions/' + id));
      const status = validateRecord('DecisionStatus', await client.exchange('resources/decision-status/' + id));
      const effect = decision.proposal.effects.find((item) => item.effectId === effectId);
      if (
        decision.decisionId !== id ||
        decision.recordOrigin !== 'NATIVE_ISSUANCE' ||
        decision.statusAtRecord !== 'ISSUED' ||
        decision.proposal.scope.meetId !== client.meetId ||
        status.decisionId !== id ||
        status.currentHeadId !== id ||
        status.reviewStatus !== 'CURRENT' ||
        status.effectStatus !== 'MANUAL_RECONCILIATION_REQUIRED' ||
        status.stayedEffectIds.includes(effectId) ||
        decision.proposal.effects.some(
          (e) => e.kind === 'CHANGE_LIFECYCLE' && status.pendingTargetIds.includes(e.target.targetId),
        ) ||
        // Only a manual outcome's payload has the field.
        !(/** @type {any} */ (effect)?.payload.officeHallReturn)
      )
        throw new Error('A current, outstanding hall return decision is required.');
      return hallReleaseOrder(client.workspaceId, decision, effect);
    },
  },
};

export async function scheduleDesk(action, options) {
  const client = await openOfficeClient(options.enrollment);
  const caps = await checkEnrollment(client);
  // The command line names one of the actions; called with another, the desk files the proposal.
  return (Object.hasOwn(actions, action) ? actions[action] : actions.file).run({ client, caps }, options);
}
runCli(import.meta.main, async () => {
  const { action, values } = readAction(
    Object.fromEntries(Object.entries(actions).map(([name, { options }]) => [name, options])),
    'Use attach with --enrollment, --command and --file, file with --enrollment and --command, show with --enrollment and --proposal, collection with --enrollment and --run, or hall-return with --enrollment, --decision and --effect.',
    'Choose attach, file, show, collection or hall-return.',
  );
  console.log(JSON.stringify(await scheduleDesk(action, values), null, 2));
});
