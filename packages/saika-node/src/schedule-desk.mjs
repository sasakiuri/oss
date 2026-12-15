// SPDX-License-Identifier: MIT
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { hallReleaseOrder } from './office-hall-return.mjs';
import { measureOriginal, uploadOriginal } from './office-upload.mjs';
import { readCommand, validateRecord } from './wire.mjs';

export async function scheduleDesk(action, options) {
  const required = {
    attach: ['command', 'file'],
    file: ['command'],
    show: ['proposal'],
    collection: ['run'],
    'hall-return': ['decision', 'effect'],
  }[action];
  if (
    !required ||
    !options.enrollment ||
    required.some((key) => !options[key]) ||
    Object.keys(options).some((key) => key !== 'enrollment' && !required.includes(key))
  )
    throw new Error(
      'Use attach with --enrollment, --command and --file, file with --enrollment and --command, show with --enrollment and --proposal, collection with --enrollment and --run, or hall-return with --enrollment, --decision and --effect.',
    );
  const client = await openOfficeClient(options.enrollment);
  const caps = await checkEnrollment(client);
  if (action === 'collection') {
    const id = validateRecord('Id', options.run);
    const report = await client.exchange('resources/runs/' + id + '/collection');
    if (report.runId !== id) throw new Error('The returned collection report belongs to a different run.');
    return report;
  }
  if (action === 'hall-return') {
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
      !effect?.payload.officeHallReturn
    )
      throw new Error('A current, outstanding hall return decision is required.');
    return hallReleaseOrder(client.workspaceId, decision, effect);
  }
  let proposalId;
  if (action === 'show') proposalId = validateRecord('Id', options.proposal);
  else {
    const cmd = readCommand(await readLocalRecord(options.command));
    if (
      cmd.operation !== 'ProposeScheduleChange' ||
      cmd.workspaceId !== client.workspaceId ||
      cmd.targetId !== cmd.payload.proposalId ||
      cmd.payload.affectedScope.meetId !== client.meetId ||
      caps.mode !== 'ACTIVE'
    )
      throw new Error('The proposal must address the enrolled meet and workspace.');
    proposalId = cmd.targetId;
    if (action === 'attach') {
      if (!['BeginBlobUpload', 'CompleteBlobUpload'].every((op) => caps.supportedCommands.includes(op)))
        throw new Error('Use the evidence enrollment for the organizer who will file this proposal.');
      const file = await open(options.file, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const source = await measureOriginal(file);
        if (
          source.expectedDigest !== cmd.payload.changeDigest &&
          !cmd.payload.evidenceRefs.some((r) => r.digest === source.expectedDigest)
        )
          throw new Error('This document is not cited by the reviewed proposal.');
        await uploadOriginal(
          client,
          file,
          source,
          cmd,
          cmd.payload.affectedScope,
          'application/octet-stream',
          cmd.commandId + '/' + source.expectedDigest,
        );
        return source;
      } finally {
        await file.close();
      }
    }
    if (!caps.supportedCommands.includes(cmd.operation)) throw new Error('An organizer enrollment is required.');
    await client.command(cmd, 'schedule-proposals', proposalId);
  }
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        ['enrollment', 'command', 'file', 'proposal', 'run', 'decision', 'effect'].map((k) => [k, { type: 'string' }]),
      ),
    });
    if (positionals.length !== 1) throw new Error('Choose attach, file, show, collection or hall-return.');
    console.log(JSON.stringify(await scheduleDesk(positionals[0], values), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
