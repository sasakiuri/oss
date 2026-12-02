// SPDX-License-Identifier: MIT
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { measureOriginal, uploadOriginal } from './office-upload.mjs';
import { readCommand, validateRecord } from './wire.mjs';

export async function scheduleDesk(action, options) {
  const required = { attach: ['command', 'file'], file: ['command'], show: ['proposal'] }[action];
  if (
    !required ||
    !options.enrollment ||
    required.some((key) => !options[key]) ||
    Object.keys(options).some((key) => key !== 'enrollment' && !required.includes(key))
  )
    throw new Error(
      'Use attach with --enrollment, --command and --file, file with --enrollment and --command, or show with --enrollment and --proposal.',
    );
  const client = await openOfficeClient(options.enrollment);
  const caps = await checkEnrollment(client);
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
      options: Object.fromEntries(['enrollment', 'command', 'file', 'proposal'].map((k) => [k, { type: 'string' }])),
    });
    if (positionals.length !== 1) throw new Error('Choose attach, file or show.');
    console.log(JSON.stringify(await scheduleDesk(positionals[0], values), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
