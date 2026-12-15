import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { resultsBooksContract } from '@/shared/ipc/contracts';

export const resultsBooksModule = defineModule({
  name: 'resultsBooks',
  deps: [
    'ipcRouter',
    'championshipOfficials',
    'recordClaimService',
    'resultsBookService',
    'resultsBookWorkspace',
    'operatorAccessService',
  ],
  register({
    ipcRouter,
    championshipOfficials,
    recordClaimService,
    resultsBookService,
    resultsBookWorkspace: workspace,
    operatorAccessService,
  }) {
    // A command answers with the championship's workspace as it stands after the command.
    ipcRouter.register(resultsBooksContract, {
      getPublicationStatus: async (input) => resultsBookService.getPublicationStatus(input.bookId),
      getWorkspace: async (input) => workspace.read(input.championshipId),
      appointOfficial: async (input) => {
        championshipOfficials.appoint(input);
        return workspace.read(input.championshipId);
      },
      revokeOfficial: async (input) => {
        championshipOfficials.revoke(input);
        return workspace.read(input.championshipId);
      },
      createRecordClaim: async (input) => {
        recordClaimService.create(input);
        return workspace.read(input.championshipId);
      },
      appendRecordClaimEntry: async (input) => {
        recordClaimService.appendEntry(input);
        return workspace.read(input.championshipId);
      },
      generateBook: async (input) => {
        resultsBookService.generateBook(input.championshipId, input.createdBy);
        return workspace.read(input.championshipId);
      },
      signBook: async (input) => {
        resultsBookService.signBook(input);
        return workspace.read(input.championshipId);
      },
      prepareBookPdf: async (input) => {
        await resultsBookService.prepareBookPdf(input);
        return workspace.read(input.championshipId);
      },
      reviewAward: async (input) => resultsBookService.reviewAward(input),
      recordAward: async (input) => {
        resultsBookService.recordAward(input, operatorAccessService.currentActor());
        return workspace.read(input.championshipId);
      },
      recordTransferEvent: async (input) => {
        resultsBookService.recordTransferEvent(input, operatorAccessService.currentActor());
        return workspace.read(input.championshipId);
      },
      recordCorrectionNotice: async (input) => {
        resultsBookService.recordCorrectionNotice(input, operatorAccessService.currentActor());
        return workspace.read(input.championshipId);
      },
      withdrawBook: async (input) => {
        resultsBookService.withdrawBook(input);
        return workspace.read(input.championshipId);
      },
      finalizeBook: async (input) => {
        await resultsBookService.finalizeBook(input);
        return workspace.read(input.championshipId);
      },
      exportArchivedBook: (input) => resultsBookService.exportBook(input.bookId, input.format, 'ARCHIVE'),
      exportBook: (input) => resultsBookService.exportBook(input.bookId, input.format),
    });
  },
});
