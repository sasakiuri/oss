// SPDX-License-Identifier: Apache-2.0
import { GetFiringPointAssignmentsByRelayToken, type RelayFiringPointAssignment } from '@/main/modules/championship';
import { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';

export function relayQueries(assignments: RelayFiringPointAssignment[]) {
  const queries = new QueryBus();
  queries.register(GetFiringPointAssignmentsByRelayToken, async () => assignments);
  return queries;
}
