// SPDX-License-Identifier: MIT
import { join } from 'node:path';
import { app } from 'electron';
import { ipcInvokeEvent } from '@/main/shared-infra/ipc/IpcRouter';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { receiptDeskContract, type DeskContext } from '@/shared/ipc/contracts/receiptDesk.contract';
import { ballotDeskContract, type BallotContext } from '@/shared/ipc/contracts/ballotDesk.contract';
import { SqliteTeamRosterRequests } from '@/main/modules/adjudication-cases';
import { BallotDeskClient } from './BallotDeskClient';
import { ReceiptDeskClient } from './ReceiptDeskClient';

export const receiptDeskModule = defineModule({
  name: 'receipt-desk',
  deps: ['ipcRouter', 'operatorAccessService', 'windowManager', 'database'],
  register({ ipcRouter, operatorAccessService, windowManager, database }) {
    const access = (event: unknown) => {
      const { sender, senderFrame } = ipcInvokeEvent(event);
      if (windowManager.findWindowIdByWebContents(sender) !== 'main' || senderFrame !== sender.mainFrame)
        throw new Error('Use the Director main window for receipt desk access.');
      const { actor, expiresAt } = operatorAccessService.status(sender.id);
      if (!actor || !expiresAt || !actor.permissions.some((p) => p === 'OFFICIATE' || p === 'ADMIN'))
        throw new Error('Sign in with the official account enrolled for this receipt desk.');
      return { actorId: actor.id, expiresAt };
    };
    async function withActor<T, C>(
      event: unknown,
      open: (actorId: string) => Promise<C>,
      action: (client: C, expiresAt: string) => Promise<T>,
    ) {
      const { actorId, expiresAt } = access(event);
      const client = await open(actorId);
      if (access(event).actorId !== actorId) throw new Error('Records desk account changed. Reconnect.');
      const result = await action(client, expiresAt);
      if (access(event).actorId !== actorId) throw new Error('Records desk account changed. Reconnect.');
      return result;
    }
    const run = <T>(
      event: unknown,
      context: DeskContext | undefined,
      action: (client: ReceiptDeskClient, expiresAt: string) => Promise<T>,
    ) =>
      withActor(
        event,
        (actor) => ReceiptDeskClient.open(join(app.getPath('userData'), 'receipt-desk.json'), actor, context),
        action,
      );
    const ballot = <T>(
      event: unknown,
      context: BallotContext | undefined,
      action: (client: BallotDeskClient, expiresAt: string) => Promise<T>,
    ) =>
      withActor(
        event,
        (actor) => BallotDeskClient.open(join(app.getPath('userData'), 'ballot-desk.json'), actor, context),
        action,
      );
    ipcRouter.register(ballotDeskContract, {
      individualProposals: ({ context, after }, event) =>
        ballot(event, context, (client) => client.individualProposals(after)),
      individualReview: ({ context, proposalId }, event) =>
        ballot(event, context, (client) => client.individualReview(proposalId)),
      issueIndividual: (input, event) => ballot(event, input.context, (client) => client.issueIndividual(input)),
      cases: ({ context, after }, event) => ballot(event, context, (client) => client.cases(after)),
      procedure: ({ context, caseId, noticeId }, event) =>
        ballot(event, context, (client) => client.procedure(caseId, noticeId)),
      recordProcedure: ({ context, request }, event) =>
        ballot(event, context, (client) => client.recordProcedure(request)),
      connect: (event) =>
        ballot(event, undefined, async (client, expiresAt) => ({ ...(await client.status()), expiresAt })),
      list: ({ context, after }, event) => ballot(event, context, (client) => client.list(after)),
      get: ({ context, proposalId }, event) => ballot(event, context, (client) => client.get(proposalId)),
      vote: (input, event) => ballot(event, input.context, (client) => client.vote(input)),
      close: (input, event) => ballot(event, input.context, (client) => client.close(input)),
    });
    ipcRouter.register(receiptDeskContract, {
      fileApprovedRoster: ({ context, localCaseId, centralCaseId, evidenceEntryId }, event) =>
        run(event, context, async (client) => {
          const requests = new SqliteTeamRosterRequests(database);
          const { eventId, digest } = requests.filedDocument(localCaseId);
          const original = await client.reviewRosterCase({
            localCaseId,
            centralCaseId,
            evidenceEntryId,
            eventId,
            digest,
          });
          const ruling = await client.approvedRoster(original, localCaseId);
          if (access(event).actorId !== context.principalId)
            throw new Error('Records desk account changed. Reconnect.');
          return requests.fileRuling(ruling);
        }),
      reviewRosterCase: ({ context, localCaseId, centralCaseId, evidenceEntryId }, event) =>
        run(event, context, async (client) => {
          const { digest, eventId } = new SqliteTeamRosterRequests(database).filedDocument(localCaseId);
          const meetId = database
            .prepare<[string], { championship_id: string }>('SELECT championship_id FROM events WHERE id=?')
            .get(eventId)?.championship_id;
          if (meetId !== context.meetId) throw new Error('The local roster request belongs to a different meet.');
          return client.reviewRosterCase({ localCaseId, centralCaseId, evidenceEntryId, digest, eventId });
        }),
      history: ({ context, caseId, after }, event) => run(event, context, (client) => client.history(caseId, after)),
      recordSubmission: ({ context, submission }, event) =>
        run(event, context, (client) => client.recordSubmission(submission)),
      connect: (event) =>
        run(event, undefined, async (client, expiresAt) => ({ ...(await client.status()), expiresAt })),
      list: ({ context, after }, event) => run(event, context, (client) => client.list(after)),
      get: ({ context, caseId }, event) => run(event, context, (client) => client.get(caseId)),
      original: ({ context, caseId }, event) => run(event, context, (client) => client.original(caseId)),
      receive: ({ context, ...command }, event) => run(event, context, (client) => client.receive(command)),
    });
  },
});
