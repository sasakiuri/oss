import type {
  CLASSIFICATION_CODES,
  SANCTION_SCOPES,
  SANCTION_AUTHORITY_BASES,
  SANCTION_OFFICIAL_ROLES,
} from './ipc/contracts/athleteSanctions.contract';
type Code = (typeof CLASSIFICATION_CODES)[number];
type Basis = (typeof SANCTION_AUTHORITY_BASES)[number];
interface SanctionRule {
  readonly scope: (typeof SANCTION_SCOPES)[number];
  readonly bases: readonly [Basis, ...Basis[]];
  readonly priority: number;
  readonly basisError: string;
}

export const sanctionRules = {
  DSQ: {
    scope: 'EVENT',
    bases: ['JURY_MAJORITY', 'POST_COMPETITION_CHECK'],
    priority: 1,
    basisError: 'DSQ requires a Jury-majority or post-competition-check authority basis',
  },
  DQB: {
    scope: 'CHAMPIONSHIP',
    bases: ['JURY_MAJORITY'],
    priority: 2,
    basisError: 'DQB requires a Jury-majority authority basis',
  },
  AD_DSQ: {
    scope: 'CHAMPIONSHIP',
    bases: ['ANTI_DOPING_DECISION'],
    priority: 3,
    basisError: 'AD-DSQ requires an anti-doping decision authority basis',
  },
} as const satisfies Record<Code, SanctionRule>;

export const sanctionAuthorities = {
  JURY_MAJORITY: { role: 'JURY_MEMBER', roleError: 'A Jury-majority decision must be recorded by a Jury Member' },
  POST_COMPETITION_CHECK: {
    role: 'EQUIPMENT_CONTROL_JURY',
    roleError: 'A post-competition check must be recorded by Equipment Control Jury',
  },
  ANTI_DOPING_DECISION: {
    role: 'ANTI_DOPING_AUTHORITY',
    roleError: 'An anti-doping decision must be recorded by the anti-doping authority',
  },
} as const satisfies Record<Basis, { role: (typeof SANCTION_OFFICIAL_ROLES)[number]; roleError: string }>;
