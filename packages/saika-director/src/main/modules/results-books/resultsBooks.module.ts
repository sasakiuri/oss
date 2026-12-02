import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { resultsBooksContract } from '@/shared/ipc/contracts';

export const resultsBooksModule = defineModule({
  name: 'resultsBooks',
  deps: ['ipcRouter', 'resultsBookService', 'operatorAccessService'],
  register({ ipcRouter, resultsBookService, operatorAccessService }) {
    ipcRouter.register(resultsBooksContract, {
      getPublicationStatus: async (input) => resultsBookService.getPublicationStatus(input.bookId),
      getWorkspace: (input) => resultsBookService.getWorkspace(input.championshipId),
      appointOfficial: (input) => resultsBookService.appointOfficial(input),
      revokeOfficial: (input) => resultsBookService.revokeOfficial(input),
      createRecordClaim: (input) => resultsBookService.createRecordClaim(input),
      appendRecordClaimEntry: (input) => resultsBookService.appendRecordClaimEntry(input),
      generateBook: (input) => resultsBookService.generateBook(input.championshipId, input.createdBy),
      signBook: (input) => resultsBookService.signBook(input),
      prepareBookPdf: (input) => resultsBookService.prepareBookPdf(input),
      reviewAward: async (input) => resultsBookService.reviewAward(input),
      recordAward: (input) => resultsBookService.recordAward(input, operatorAccessService.currentActor()),
      recordTransferEvent: (input) =>
        resultsBookService.recordTransferEvent(input, operatorAccessService.currentActor()),
      recordCorrectionNotice: (input) =>
        resultsBookService.recordCorrectionNotice(input, operatorAccessService.currentActor()),
      withdrawBook: (input) => resultsBookService.withdrawBook(input),
      finalizeBook: (input) => resultsBookService.finalizeBook(input),
      exportArchivedBook: (input) => resultsBookService.exportBook(input.bookId, input.format, 'ARCHIVE'),
      exportBook: (input) => resultsBookService.exportBook(input.bookId, input.format),
    });
  },
});
