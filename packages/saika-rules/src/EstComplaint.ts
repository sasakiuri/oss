// SPDX-License-Identifier: Apache-2.0
import type { EstComplaintCapability } from './EstComplaintPolicy';
import type { CompetitionRound } from './RulePackDefinition';
import type { RulePackIdentity } from './RulePackIdentity';

export type { EstComplaintCapability, EstComplaintProcedure, RuleEstComplaintIssue } from './EstComplaintPolicy';
export { findEstComplaintProcedure, validateEstComplaintCapability } from './EstComplaintPolicy';

/** The selected edition accompanies the policy only when a complaint is presented. */
export interface EstComplaintRuleContext extends EstComplaintCapability {
  readonly round: CompetitionRound;
  readonly identity: RulePackIdentity;
}
