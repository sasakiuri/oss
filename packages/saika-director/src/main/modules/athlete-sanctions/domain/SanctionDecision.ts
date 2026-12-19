import { sanctionRules, sanctionAuthorities } from '@/shared/sanctionRules';
import { requiredText, optionalText, validDate } from '@/main/domain/guards';
import {
  CLASSIFICATION_CODES,
  SANCTION_SCOPES,
  SANCTION_AUTHORITY_BASES,
  SANCTION_OFFICIAL_ROLES,
  SANCTION_AUTHORIZATION_MODES,
  SANCTION_DECISION_TYPES,
} from '@/shared/ipc/contracts/athleteSanctions.contract';
import { withoutReversed } from '@/main/domain/withoutReversed';

export type SanctionClassificationCode = (typeof CLASSIFICATION_CODES)[number];
export type SanctionScope = (typeof SANCTION_SCOPES)[number];
export type SanctionAuthorityBasis = (typeof SANCTION_AUTHORITY_BASES)[number];
export type SanctionOfficialRole = (typeof SANCTION_OFFICIAL_ROLES)[number];
export type SanctionAuthorizationMode = (typeof SANCTION_AUTHORIZATION_MODES)[number];
export type SanctionDecisionType = (typeof SANCTION_DECISION_TYPES)[number];

export interface SanctionAuthorization {
  readonly basis: SanctionAuthorityBasis;
  readonly authorityReference: string;
  readonly officialName: string;
  readonly officialRole: SanctionOfficialRole;
  readonly officialActorId: string | null;
  readonly mode: SanctionAuthorizationMode;
}

export class SanctionDecision {
  private constructor(
    readonly id: string,
    readonly athleteIdentityId: string,
    readonly sourceEventId: string,
    readonly decisionType: SanctionDecisionType,
    readonly classificationCode: SanctionClassificationCode,
    readonly scope: SanctionScope,
    readonly authorization: SanctionAuthorization,
    readonly ruleReference: string,
    readonly incidentReportNumber: string | null,
    readonly publicRemark: string,
    readonly internalNote: string | null,
    readonly decidedAt: Date,
    readonly recordedAt: Date,
    readonly reversesDecisionId: string | null,
  ) {
    Object.freeze(this.authorization);
    Object.freeze(this);
  }

  static impose(props: {
    id?: string;
    athleteIdentityId: string;
    sourceEventId: string;
    classificationCode: SanctionClassificationCode;
    scope: SanctionScope;
    authorization: SanctionAuthorization;
    ruleReference: string;
    incidentReportNumber?: string | null;
    publicRemark: string;
    internalNote?: string | null;
    decidedAt?: Date;
    recordedAt?: Date;
  }): SanctionDecision {
    return SanctionDecision.build({ ...props, decisionType: 'IMPOSED', reversesDecisionId: null });
  }

  static revoke(
    imposed: SanctionDecision,
    props: {
      id?: string;
      authorization: SanctionAuthorization;
      ruleReference: string;
      reason: string;
      internalNote?: string | null;
      decidedAt?: Date;
      recordedAt?: Date;
    },
  ): SanctionDecision {
    if (imposed.decisionType !== 'IMPOSED') throw new Error('Only an imposed sanction can be revoked');
    return SanctionDecision.build({
      ...props,
      athleteIdentityId: imposed.athleteIdentityId,
      sourceEventId: imposed.sourceEventId,
      decisionType: 'REVOKED',
      classificationCode: imposed.classificationCode,
      scope: imposed.scope,
      incidentReportNumber: imposed.incidentReportNumber,
      publicRemark: props.reason,
      reversesDecisionId: imposed.id,
    });
  }

  static reconstruct(props: {
    id: string;
    athleteIdentityId: string;
    sourceEventId: string;
    decisionType: SanctionDecisionType;
    classificationCode: SanctionClassificationCode;
    scope: SanctionScope;
    authorization: SanctionAuthorization;
    ruleReference: string;
    incidentReportNumber: string | null;
    publicRemark: string;
    internalNote: string | null;
    decidedAt: Date;
    recordedAt: Date;
    reversesDecisionId: string | null;
  }): SanctionDecision {
    return SanctionDecision.build(props);
  }

  private static build(props: {
    id?: string;
    athleteIdentityId: string;
    sourceEventId: string;
    decisionType: SanctionDecisionType;
    classificationCode: SanctionClassificationCode;
    scope: SanctionScope;
    authorization: SanctionAuthorization;
    ruleReference: string;
    incidentReportNumber?: string | null;
    publicRemark: string;
    internalNote?: string | null;
    decidedAt?: Date;
    recordedAt?: Date;
    reversesDecisionId: string | null;
  }): SanctionDecision {
    if (!SANCTION_DECISION_TYPES.includes(props.decisionType)) throw new Error('decisionType is invalid');
    assertSanctionShape(props.classificationCode, props.scope, props.authorization);
    if ((props.decisionType === 'IMPOSED') !== (props.reversesDecisionId === null)) {
      throw new Error('Only REVOKED sanction decisions may reverse an imposed decision');
    }
    return new SanctionDecision(
      props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      requiredText(props.athleteIdentityId, 'athleteIdentityId'),
      requiredText(props.sourceEventId, 'sourceEventId'),
      props.decisionType,
      props.classificationCode,
      props.scope,
      normalizeAuthorization(props.authorization),
      requiredText(props.ruleReference, 'ruleReference'),
      optionalText(props.incidentReportNumber),
      requiredText(props.publicRemark, 'publicRemark'),
      optionalText(props.internalNote),
      validDate(props.decidedAt ?? new Date(), 'decidedAt'),
      validDate(props.recordedAt ?? new Date(), 'recordedAt'),
      props.reversesDecisionId ? requiredText(props.reversesDecisionId, 'reversesDecisionId') : null,
    );
  }
}

/** True when the sanction covers the event: the whole Championship, or the event it was imposed in. */
export function sanctionAppliesToEvent(decision: SanctionDecision, eventId: string): boolean {
  return decision.scope === 'CHAMPIONSHIP' || decision.sourceEventId === eventId;
}

export function getActiveSanctionDecisions(history: readonly SanctionDecision[]): SanctionDecision[] {
  return withoutReversed(history, {
    reverses: (decision) => decision.reversesDecisionId,
    isActive: (decision) => decision.decisionType === 'IMPOSED',
  }).sort(compareDecisions);
}

/** Active sanctions by athlete in decision time and ID order. */
export function groupApplicableDecisions(
  decisions: readonly SanctionDecision[],
  eventId: string,
): ReadonlyMap<string, SanctionDecision[]> {
  const grouped = new Map<string, SanctionDecision[]>();
  for (const decision of getActiveSanctionDecisions(decisions)) {
    if (!sanctionAppliesToEvent(decision, eventId)) continue;
    const values = grouped.get(decision.athleteIdentityId) ?? [];
    values.push(decision);
    grouped.set(decision.athleteIdentityId, values);
  }
  return grouped;
}

export function selectEffectiveSanction(decisions: readonly SanctionDecision[]): SanctionDecision | null {
  return (
    [...decisions].sort((left, right) => {
      const priority =
        sanctionRules[right.classificationCode].priority - sanctionRules[left.classificationCode].priority;
      return priority || compareDecisions(right, left);
    })[0] ?? null
  );
}

function assertSanctionShape(
  code: SanctionClassificationCode,
  scope: SanctionScope,
  authorization: SanctionAuthorization,
): void {
  if (!CLASSIFICATION_CODES.includes(code)) throw new Error('classificationCode is invalid');
  if (!SANCTION_SCOPES.includes(scope)) throw new Error('scope is invalid');
  const rule = sanctionRules[code];
  if (rule.scope === 'EVENT' && scope !== rule.scope) throw new Error('DSQ must apply to every phase of one event');
  if (scope !== rule.scope) {
    throw new Error(`${code} must apply to every event in the Championship`);
  }
  if (!rule.bases.some((basis) => basis === authorization.basis)) throw new Error(rule.basisError);
  const authority = sanctionAuthorities[authorization.basis];
  if (authorization.officialRole !== authority.role) throw new Error(authority.roleError);
}

function normalizeAuthorization(value: SanctionAuthorization): SanctionAuthorization {
  if (!SANCTION_AUTHORITY_BASES.includes(value.basis)) throw new Error('authorization basis is invalid');
  if (!SANCTION_OFFICIAL_ROLES.includes(value.officialRole)) throw new Error('officialRole is invalid');
  if (!SANCTION_AUTHORIZATION_MODES.includes(value.mode)) throw new Error('authorization mode is invalid');
  if (value.mode === 'AUTHENTICATED_SESSION' && !optionalText(value.officialActorId)) {
    throw new Error('Authenticated sanction authorization requires an actor ID');
  }
  if (value.mode === 'MANUAL_ATTESTATION' && optionalText(value.officialActorId)) {
    throw new Error('Manual sanction authorization cannot claim an authenticated actor ID');
  }
  return {
    basis: value.basis,
    authorityReference: requiredText(value.authorityReference, 'authorityReference'),
    officialName: requiredText(value.officialName, 'officialName'),
    officialRole: value.officialRole,
    officialActorId: optionalText(value.officialActorId),
    mode: value.mode,
  };
}

function compareDecisions(left: SanctionDecision, right: SanctionDecision): number {
  return left.decidedAt.getTime() - right.decidedAt.getTime() || left.id.localeCompare(right.id);
}
