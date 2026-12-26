// SPDX-License-Identifier: Apache-2.0

import { LaneSignalService, type ILaneSignalRepository } from '@/main/modules/lane-signal';

import {
  EstComplaintSignalState,
  type EstComplaintIssue,
  type EstComplaintSignalContext,
} from '../domain/EstComplaintSignalState';

export class EstComplaintSignalService extends LaneSignalService<
  EstComplaintSignalState,
  { issue: EstComplaintIssue; context: EstComplaintSignalContext; message?: string | null },
  'signalId'
> {
  constructor(repository: ILaneSignalRepository<EstComplaintSignalState>) {
    super(repository, {
      idKey: 'signalId',
      declare: (declaration) => EstComplaintSignalState.signal(declaration),
      errors: {
        alreadyActive: (activeId) => `EST complaint signal ${activeId} is already active`,
        noneActive: 'No active EST complaint signal to clear',
        mismatch: (requestedId, activeId) => `Signal ${requestedId} does not match active signal ${activeId}`,
      },
    });
  }
}
