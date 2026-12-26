// SPDX-License-Identifier: Apache-2.0
import type { AcceptedCaseWithdrawal } from '@sasakiuri/saika-protocol/v3';

export function WithdrawalDetails({ withdrawal }: { withdrawal: AcceptedCaseWithdrawal }) {
  return (
    <dl aria-label="Withdrawal request" className="space-y-1 break-words">
      <dt>Withdrawal request</dt>
      <dd>{withdrawal.requestId}</dd>
      <dt>Requesting party</dt>
      <dd>{withdrawal.partyId}</dd>
      <dt>Adopted withdrawal clause</dt>
      <dd>
        {withdrawal.ruleRef.edition} · {withdrawal.ruleRef.clause}
      </dd>
    </dl>
  );
}
