import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { resultsBooksContract } from '@/shared/ipc/contracts';

export const resultsBooksModule = defineModule({
  name: 'resultsBooks',
  deps: [
    'ipcRouter',
    'championshipOfficials',
    'recordClaimService',
    'resultsBookEditionService',
    'resultsBookDistributionRegister',
    'resultsBookWorkspace',
    'operatorAccessService',
  ],
  register({
    ipcRouter,
    championshipOfficials: officials,
    recordClaimService: claims,
    resultsBookEditionService: editions,
    resultsBookDistributionRegister: register,
    resultsBookWorkspace: workspace,
    operatorAccessService,
  }) {
    // A command answers with the championship's workspace as it stands after the command.
    ipcRouter.register(resultsBooksContract, {
      getPublicationStatus: async (input) => register.getPublicationStatus(input.bookId),
      getWorkspace: async (input) => workspace.read(input.championshipId),
      appointOfficial: async (input) => {
        officials.appoint(input);
        return workspace.read(input.championshipId);
      },
      revokeOfficial: async (input) => {
        officials.revoke(input);
        return workspace.read(input.championshipId);
      },
      createRecordClaim: async (input) => {
        claims.create(input);
        return workspace.read(input.championshipId);
      },
      appendRecordClaimEntry: async (input) => {
        claims.appendEntry(input);
        return workspace.read(input.championshipId);
      },
      generateBook: async (input) => {
        editions.generateBook(input.championshipId, input.createdBy);
        return workspace.read(input.championshipId);
      },
      signBook: async (input) => {
        editions.signBook(input);
        return workspace.read(input.championshipId);
      },
      prepareBookPdf: async (input) => {
        await editions.prepareBookPdf(input);
        return workspace.read(input.championshipId);
      },
      reviewAward: async (input) => register.reviewAward(input),
      recordAward: async (input) => {
        register.recordAward(input, operatorAccessService.currentActor());
        return workspace.read(input.championshipId);
      },
      recordTransferEvent: async (input) => {
        register.recordTransferEvent(input, operatorAccessService.currentActor());
        return workspace.read(input.championshipId);
      },
      recordCorrectionNotice: async (input) => {
        register.recordCorrectionNotice(input, operatorAccessService.currentActor());
        return workspace.read(input.championshipId);
      },
      withdrawBook: async (input) => {
        register.withdrawBook(input);
        return workspace.read(input.championshipId);
      },
      finalizeBook: async (input) => {
        await editions.finalizeBook(input);
        return workspace.read(input.championshipId);
      },
      exportArchivedBook: (input) => editions.exportBook(input.bookId, input.format, 'ARCHIVE'),
      exportBook: (input) => editions.exportBook(input.bookId, input.format),
    });
  },
});
