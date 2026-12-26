// SPDX-License-Identifier: Apache-2.0

import { LaneSignalService, type ILaneSignalRepository } from '@/main/modules/lane-signal';

import {
  QualificationMalfunctionSignalState,
  type QualificationMalfunctionSignalContext,
} from '../domain/QualificationMalfunctionSignalState';

export class QualificationMalfunctionSignalService extends LaneSignalService<
  QualificationMalfunctionSignalState,
  { context: QualificationMalfunctionSignalContext; message?: string | null },
  'signalId'
> {
  constructor(repository: ILaneSignalRepository<QualificationMalfunctionSignalState>) {
    super(repository, {
      idKey: 'signalId',
      declare: (declaration) => QualificationMalfunctionSignalState.signal(declaration),
      errors: {
        alreadyActive: (activeId) => `Qualification malfunction signal ${activeId} is already active`,
        noneActive: 'No active qualification malfunction signal to clear',
        mismatch: (requestedId, activeId) => `Signal ${requestedId} does not match active signal ${activeId}`,
      },
    });
  }
}
