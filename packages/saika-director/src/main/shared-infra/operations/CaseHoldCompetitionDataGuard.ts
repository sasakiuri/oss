import {
  competitionDataOperationLabel,
  type CompetitionDataOperationContext,
  type ICompetitionDataGuard,
} from './CompetitionDataGuard';

/** The scope-linked procedure cases of a competition and their entries. */
export interface ScopedCaseSource<Entry> {
  findCasesByScope(scope: { scopeType: 'COMPETITION'; scopeId: string }): readonly {
    readonly id: string;
    readonly laneId: string | null;
  }[];
  findEntriesByCaseIds(caseIds: readonly string[]): Map<string, Entry[]>;
}

/**
 * Refuses a competition data operation while a case linked to the competition holds its data: a case of the
 * affected Lane, or a range-wide case. `refusal` words the error from the short case references and the operation.
 */
export class CaseHoldCompetitionDataGuard<Entry> implements ICompetitionDataGuard {
  constructor(
    private readonly cases: ScopedCaseSource<Entry>,
    private readonly holdsData: (entries: readonly Entry[]) => boolean,
    private readonly refusal: (references: string, operation: string) => string,
  ) {}

  assertAllowed(context: CompetitionDataOperationContext): void {
    const cases = this.cases
      .findCasesByScope({ scopeType: 'COMPETITION', scopeId: context.competitionId })
      .filter((value) => context.laneId === undefined || value.laneId === null || value.laneId === context.laneId);
    const entries = this.cases.findEntriesByCaseIds(cases.map((value) => value.id));
    const holding = cases.filter((value) => this.holdsData(entries.get(value.id) ?? []));
    if (holding.length === 0) return;

    const references = holding.map((value) => value.id.slice(0, 8)).join(', ');
    throw new Error(this.refusal(references, competitionDataOperationLabel(context.operation)));
  }
}
