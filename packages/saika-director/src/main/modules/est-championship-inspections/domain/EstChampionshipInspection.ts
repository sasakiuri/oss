import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, optionalText, validDate } from '@/main/domain/guards';
import { EST_INSPECTION_OUTCOMES } from '@/shared/ipc/contracts/estChampionshipInspections.contract';

export type EstInspectionOutcome = (typeof EST_INSPECTION_OUTCOMES)[number];

interface EstInspectionPlanFields {
  readonly id: string;
  readonly championshipId: string;
  readonly versionNumber: number;
  readonly targetIdentifiers: readonly string[];
  readonly methodStatement: string;
  readonly createdBy: string;
  readonly createdAt: Date;
}

export class EstInspectionPlan extends frozenRecord<EstInspectionPlanFields>() {
  private constructor(fields: EstInspectionPlanFields) {
    super(fields);
  }

  static create(props: {
    id?: string;
    championshipId: string;
    versionNumber: number;
    targetIdentifiers: readonly string[];
    methodStatement: string;
    createdBy: string;
    createdAt?: Date;
  }): EstInspectionPlan {
    if (!Number.isInteger(props.versionNumber) || props.versionNumber < 1) {
      throw new Error('versionNumber must be a positive integer');
    }
    const targetIdentifiers = [
      ...new Set(props.targetIdentifiers.map((value) => requiredText(value, 'targetIdentifier'))),
    ];
    if (targetIdentifiers.length === 0) throw new Error('At least one EST target must be included in the plan');
    return new EstInspectionPlan({
      id: props.id ?? crypto.randomUUID(),
      championshipId: requiredText(props.championshipId, 'championshipId'),
      versionNumber: props.versionNumber,
      targetIdentifiers: Object.freeze(targetIdentifiers),
      methodStatement: requiredText(props.methodStatement, 'methodStatement'),
      createdBy: requiredText(props.createdBy, 'createdBy'),
      createdAt: validDate(props.createdAt ?? new Date(), 'createdAt'),
    });
  }

  static reconstruct(props: EstInspectionPlanFields) {
    return EstInspectionPlan.create(props);
  }
}

interface EstInspectionEntryFields {
  readonly id: string;
  readonly planId: string;
  readonly targetIdentifier: string;
  readonly outcome: EstInspectionOutcome;
  readonly statement: string;
  readonly evidenceReference: string | null;
  readonly performedBy: string;
  readonly technicalDelegateName: string;
  readonly inspectedAt: Date;
  readonly recordedAt: Date;
  readonly revokedEntryId: string | null;
}

export class EstInspectionEntry extends frozenRecord<EstInspectionEntryFields>() {
  private constructor(fields: EstInspectionEntryFields) {
    super(fields);
  }

  static create(props: {
    id?: string;
    planId: string;
    targetIdentifier: string;
    outcome: EstInspectionOutcome;
    statement: string;
    evidenceReference?: string;
    performedBy: string;
    technicalDelegateName: string;
    inspectedAt: Date;
    recordedAt?: Date;
    revokedEntryId?: string;
  }): EstInspectionEntry {
    if (!EST_INSPECTION_OUTCOMES.includes(props.outcome)) throw new Error('outcome is invalid');
    return new EstInspectionEntry({
      id: props.id ?? crypto.randomUUID(),
      planId: requiredText(props.planId, 'planId'),
      targetIdentifier: requiredText(props.targetIdentifier, 'targetIdentifier'),
      outcome: props.outcome,
      statement: requiredText(props.statement, 'statement'),
      evidenceReference: optionalText(props.evidenceReference),
      performedBy: requiredText(props.performedBy, 'performedBy'),
      technicalDelegateName: requiredText(props.technicalDelegateName, 'technicalDelegateName'),
      inspectedAt: validDate(props.inspectedAt, 'inspectedAt'),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
      revokedEntryId: optionalText(props.revokedEntryId),
    });
  }

  static reconstruct(props: Parameters<typeof EstInspectionEntry.create>[0] & { id: string; recordedAt: Date }) {
    return EstInspectionEntry.create(props);
  }
}

export interface EstInspectionTargetAssessment {
  readonly targetIdentifier: string;
  readonly status: 'PENDING' | EstInspectionOutcome;
  readonly latestEntry: EstInspectionEntry | null;
}

export interface EstInspectionAssessment {
  readonly ready: boolean;
  readonly ruleReference: 'ISSF 6.3.2.8';
  readonly targets: readonly EstInspectionTargetAssessment[];
}

export interface IEstChampionshipInspectionPolicy {
  assess(plan: EstInspectionPlan, entries: readonly EstInspectionEntry[]): EstInspectionAssessment;
}

export class IssfEstChampionshipInspectionPolicy implements IEstChampionshipInspectionPolicy {
  assess(plan: EstInspectionPlan, entries: readonly EstInspectionEntry[]): EstInspectionAssessment {
    const revokedIds = new Set(entries.flatMap((entry) => (entry.revokedEntryId ? [entry.revokedEntryId] : [])));
    const targets: EstInspectionTargetAssessment[] = plan.targetIdentifiers.map((targetIdentifier) => {
      const latestEntry =
        entries
          .filter(
            (entry) =>
              entry.targetIdentifier === targetIdentifier && !entry.revokedEntryId && !revokedIds.has(entry.id),
          )
          .at(-1) ?? null;
      return {
        targetIdentifier,
        status: latestEntry?.outcome ?? 'PENDING',
        latestEntry,
      };
    });
    return {
      ready: targets.length > 0 && targets.every((target) => target.status === 'PASSED'),
      ruleReference: 'ISSF 6.3.2.8',
      targets,
    };
  }
}
