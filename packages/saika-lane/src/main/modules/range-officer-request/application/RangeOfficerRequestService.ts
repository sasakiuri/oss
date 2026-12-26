// SPDX-License-Identifier: Apache-2.0
import { LaneSignalService, type ILaneSignalRepository } from '@/main/modules/lane-signal';

import { RangeOfficerRequestState, type RangeOfficerRequestCategory } from '../domain/RangeOfficerRequestState';

export class RangeOfficerRequestService extends LaneSignalService<
  RangeOfficerRequestState,
  { category: RangeOfficerRequestCategory; message?: string | null },
  'requestId'
> {
  constructor(repository: ILaneSignalRepository<RangeOfficerRequestState>) {
    super(repository, {
      idKey: 'requestId',
      declare: (declaration) => RangeOfficerRequestState.request(declaration),
      errors: {
        alreadyActive: (activeId) => `Range Officer request ${activeId} is already active`,
        noneActive: 'No active Range Officer request to clear',
        mismatch: (requestedId, activeId) => `Request ${requestedId} does not match active request ${activeId}`,
      },
    });
  }
}
