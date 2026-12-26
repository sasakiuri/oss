// SPDX-License-Identifier: Apache-2.0

import {
  captureLaneSignalContext,
  type LaneSignalContextWording,
  type LaneSignalContextSources,
} from '@/main/modules/lane-signal';

import type { IQualificationMalfunctionSignalContextSource } from '../domain/IQualificationMalfunctionSignalContextSource';
import type { QualificationMalfunctionSignalContext } from '../domain/QualificationMalfunctionSignalState';

const WORDING: LaneSignalContextWording = {
  inactiveCompetition: 'A qualification malfunction can only be declared during an active competition',
  unassignedAthlete: 'An assigned athlete is required to declare a qualification malfunction',
};

/** Reads the current competition, athlete assignment, session and exposure as one trusted snapshot. */
export class LaneQualificationMalfunctionContextSource implements IQualificationMalfunctionSignalContextSource {
  constructor(private readonly sources: LaneSignalContextSources) {}

  async capture(): Promise<QualificationMalfunctionSignalContext> {
    return (await captureLaneSignalContext(this.sources, WORDING)).context;
  }
}
