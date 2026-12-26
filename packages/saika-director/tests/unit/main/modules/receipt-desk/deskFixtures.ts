// SPDX-License-Identifier: Apache-2.0
import { afterAll, beforeAll, beforeEach } from 'vitest';

import { deskCredentials, startDeskNode, writeEnrollment } from '../../../../helpers/fakeDeskNode';

export const workspaceId = '00000000-0000-4000-8000-000000000001';
export const meetId = '00000000-0000-4000-8000-000000000002';
export const principalId = '00000000-0000-4000-8000-000000000003';
export const personId = '00000000-0000-4000-8000-000000000004';
export const profileId = '00000000-0000-4000-8000-000000000005';
export const caseId = '00000000-0000-4000-8000-000000000006';
export const commandId = '00000000-0000-4000-8000-000000000007';
export const otherId = '00000000-0000-4000-8000-0000000000ff';
export const enteredAt = '2026-12-01T10:00:00.000Z';

/** Starts one fake Node for the test file and clears its requests and route before each test. */
export function useDeskNode() {
  const state = {} as {
    credentials: ReturnType<typeof deskCredentials>;
    node: Awaited<ReturnType<typeof startDeskNode>>;
  };
  beforeAll(async () => {
    state.credentials = deskCredentials();
    state.node = await startDeskNode(state.credentials.dir);
  });
  afterAll(async () => {
    await state.node.close();
    state.credentials.remove();
  });
  beforeEach(() => {
    state.node.requests.length = 0;
    state.node.serve(() => undefined);
  });
  return {
    get node() {
      return state.node;
    },
    get dir() {
      return state.credentials.dir;
    },
    context: () => ({
      origin: state.node.origin,
      workspaceId,
      meetId,
      principalId,
      serverPublicKeySha256: state.credentials.serverPublicKeySha256,
    }),
    enrollment: (extra: Record<string, unknown> = {}) =>
      writeEnrollment(state.credentials.dir, {
        origin: state.node.origin,
        workspaceId,
        meetId,
        principalId,
        serverPublicKeySha256: state.credentials.serverPublicKeySha256,
        ...extra,
      }),
    /** The requests as `METHOD path` lines. */
    calls: () => state.node.requests.map(({ method, path }) => method + ' ' + path),
  };
}

export const capabilities = (extra: Record<string, unknown> = {}) => ({
  wireMajor: 3,
  workspaceId,
  meetId,
  principalId,
  supportedCommands: [] as string[],
  profileId,
  mode: 'ACTIVE',
  ...extra,
});

export const ref = (kind: string, schemaId: string, id: string) => ({
  kind,
  schemaId,
  id,
  href: '/api/v3/resources/' + kind + '/' + id,
});

export const ack = (operation: string, targetId: string, resultRef: unknown, id = commandId) => ({
  commandId: id,
  operation,
  targetId,
  phase: 'COMMITTED',
  resultRef,
  replayed: false,
});

export const time = (recordedAt = enteredAt) => ({
  occurredAt: null,
  recordedAt,
  uncertaintyMs: null,
  basis: 'RECEIPT',
  evidenceRefs: [],
});

export const scope = (extra: Record<string, unknown> = {}) => ({
  meetId,
  coverage: 'MEET',
  eventIds: [],
  roundIds: [],
  attemptIds: [],
  cellIds: [],
  ...extra,
});

/** The facts a desk files for a case. */
export const caseFacts = (extra: Record<string, unknown> = {}) => ({
  caseId,
  caseKind: 'OTHER',
  scope: scope(),
  reportedByRef: null,
  reporterDescription: null,
  representation: null,
  receivedByPersonId: null,
  incidentTime: null,
  reportedTime: null,
  synchronizedAt: null,
  language: null,
  medium: 'PAPER',
  sourceReceiptNumber: null,
  facts: 'Filed at the desk',
  requestedRelief: null,
  evidenceRefs: [],
  ...extra,
});

/** A procedure case as the Node returns it. */
export const caseRecord = (extra: Record<string, unknown> = {}) => ({
  ...caseFacts(),
  received: time(),
  caseRevision: '1',
  enteredAt,
  enteredByPrincipalId: principalId,
  enteredByPersonId: null,
  receiptNumber: caseId,
  admissibility: 'UNDECIDED',
  lifecycle: 'OPEN',
  relatedCaseIds: [],
  decisionHeadId: null,
  ...extra,
});

export const digestOf = (letter: string) => 'sha256:' + letter.repeat(64);
