// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { request } from 'node:https';
import {
  nodeRequestOptions,
  readLocalRecord,
  readNodeCredentials,
  type NodeCredentials,
} from '@sasakiuri/saika-protocol/v3-node/node-credentials';
import {
  checkClientCertificateTime,
  peerCertificateTimeProblem,
  serverIdentityOptions,
} from '@sasakiuri/saika-protocol/v3-node/tls-identity';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import type * as v3 from '@sasakiuri/saika-protocol/v3';
import { z } from 'zod';
import {
  DESK_PAGE_SIZE,
  receiptDeskContext,
  receiptDeskId,
  type DeskContext,
} from '@/shared/ipc/contracts/receiptDesk.contract';
import { readsWire } from '@/shared/ipc/contracts/wire.schema';
const enrollment = receiptDeskContext.extend({
  personId: receiptDeskId.optional(),
  caFile: z.string().min(1),
  certificateFile: z.string().min(1),
  keyFile: z.string().min(1),
  bearerTokenFile: z.string().min(1),
});
const capabilities = z.object({
  wireMajor: z.literal(3),
  workspaceId: receiptDeskId,
  meetId: receiptDeskId,
  principalId: receiptDeskId,
  personId: receiptDeskId.optional(),
  supportedCommands: z.array(z.string()),
  profileId: receiptDeskId,
  mode: z.enum(['ACTIVE', 'RECOVERY', 'REPLAY']),
});

/** The path of a v3 resource, or of a page of a resource collection when no id is given. */
export function resourcePath(kind: string, id?: string, query: Record<string, string | null> = {}) {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (value !== null) search.set(name, value);
  const path = '/api/v3/resources/' + kind + (id === undefined ? '' : '/' + encodeURIComponent(id));
  return search.size ? path + '?' + search : path;
}

/** A reference to a resource of one kind; its `href` must be the resource's own path. */
export function resourceRef<K extends string, S extends string>(kind: K, schema: S) {
  return readsWire<v3.ResourceRef, 'kind' | 'schemaId'>()(
    z
      .object({ kind: z.literal(kind), schemaId: z.literal(schema), id: receiptDeskId, href: z.string() })
      .refine((ref) => ref.href === resourcePath(kind, ref.id)),
  );
}

/** Fetch and validate a page of references before following any of its links. */
export function resourceCollection<K extends string, S extends string>(kind: K, schema: S) {
  const ref = resourceRef(kind, schema);
  const page = z.object({ items: z.array(ref).max(DESK_PAGE_SIZE), next: receiptDeskId.nullable() });
  return {
    ref,
    async page(connection: DeskConnection, after: string | null, caseId: string | null = null) {
      const path = resourcePath(kind, undefined, { caseId, limit: String(DESK_PAGE_SIZE), after });
      const data = page.parse(await connection.exchange(path));
      return { items: data.items.map((item) => item.id), next: data.next };
    },
  };
}

export const caseCollection = resourceCollection('cases', 'ProcedureCase');

type ResultRef = z.ZodType<v3.ResourceRef>;

/** The acknowledgement of a committed command; the desk reads only committed results with their resource. */
const acknowledgement = readsWire<v3.CommandResult, 'phase' | 'resultRef'>()(
  z.object({
    commandId: receiptDeskId,
    operation: z.string(),
    targetId: receiptDeskId,
    phase: z.literal('COMMITTED'),
    resultRef: readsWire<v3.ResourceRef>()(
      z.object({ kind: z.string(), schemaId: z.string(), id: receiptDeskId, href: z.string() }),
    ),
  }),
);

const problem = z.object({ code: z.string().min(1).max(80) });
const declined = (status: number) => `Records desk request was declined (HTTP ${status}).`;
/** The problems with their own instruction, by `status code`; the desk reports any other problem as declined. */
const problemMessages: Readonly<Record<string, (status: number) => string>> = {
  '503 STORAGE_FAULT': () =>
    'Ledger storage is unavailable (STORAGE_FAULT). Check the saved record after storage is restored.',
  '403 ACCESS_DENIED': (status) =>
    declined(status) + ' Check the enrollment for this certificate and account before retrying.',
  '412 PROFILE_CHANGED': () => 'The records desk profile changed. Reconnect and review the filing again.',
};
export class NodeProblem extends Error {
  /**
   * Whether the message is the problem's own instruction, such as checking a possibly saved record after a
   * storage fault. A call site may replace only an uninstructed message with its own wording of the refusal.
   */
  readonly instructed: boolean;
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    const message = problemMessages[status + ' ' + code];
    super((message ?? declined)(status));
    this.instructed = message !== undefined;
  }
}

export class DeskConnection {
  private readonly requestOptions: ReturnType<typeof nodeRequestOptions>;
  private constructor(
    readonly context: DeskContext,
    private readonly credentials: NodeCredentials,
    readonly personId?: string,
  ) {
    this.requestOptions = nodeRequestOptions(
      credentials,
      context.principalId,
      serverIdentityOptions(context.serverPublicKeySha256),
    );
  }
  static async open(filename: string, actorId: string, expected?: DeskContext & { personId?: string }, ballot = false) {
    let config;
    try {
      config = enrollment.parse(parseWireJson(await readLocalRecord(filename)));
    } catch {
      throw new Error('The records desk enrollment is missing or invalid.');
    }
    const origin = new URL(config.origin);
    if (
      origin.protocol !== 'https:' ||
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    )
      throw new Error('Set an HTTPS origin in the records desk enrollment.');
    const context = receiptDeskContext.parse({ ...config, origin: origin.origin });
    if (context.principalId !== actorId)
      throw new Error('Sign in with the Director account enrolled for this records desk.');
    if (
      expected &&
      (context.origin !== expected.origin ||
        (config.profileId !== undefined &&
          expected.profileId !== undefined &&
          config.profileId !== expected.profileId) ||
        context.serverPublicKeySha256 !== expected.serverPublicKeySha256 ||
        context.meetId !== expected.meetId ||
        context.workspaceId !== expected.workspaceId ||
        context.principalId !== expected.principalId)
    )
      throw new Error('Records desk enrollment changed. Reconnect before continuing.');
    if (expected?.profileId) context.profileId = expected.profileId;
    const personId = ballot ? receiptDeskId.parse(config.personId) : undefined;
    if (ballot && expected && personId !== expected.personId) throw new Error('The enrolled voter changed. Reconnect.');
    try {
      return new DeskConnection(context, await readNodeCredentials(filename, config), personId);
    } catch {
      throw new Error('The local records desk credentials are unavailable.');
    }
  }

  async capabilities() {
    const result = capabilities.parse(await this.exchange('/api/v3/capabilities'));
    if (this.context.profileId && result.profileId !== this.context.profileId)
      throw new NodeProblem(412, 'PROFILE_CHANGED');
    if (
      result.workspaceId !== this.context.workspaceId ||
      result.meetId !== this.context.meetId ||
      result.principalId !== this.context.principalId ||
      (this.personId !== undefined && result.personId !== this.personId)
    )
      throw new Error('The authenticated records desk differs from the local enrollment.');
    return result;
  }
  /**
   * Sends a command and returns the resource of its committed result. An acknowledgement of another command,
   * operation or target fails with `mismatch`.
   */
  async submit<R extends ResultRef>(command: v3.Command, resultRef: R, mismatch: string): Promise<z.output<R>> {
    const ack = acknowledgement.parse(await this.exchange('/api/v3/commands', command));
    if (ack.commandId !== command.commandId || ack.operation !== command.operation || ack.targetId !== command.targetId)
      throw new Error(mismatch);
    return resultRef.parse(ack.resultRef);
  }

  async exchange(path: string, command?: v3.Command, expectedDigest?: string): Promise<unknown> {
    // Validate the destination before a capability check or any request carrying the desk's credentials.
    if (!path.startsWith('/') || path.startsWith('//') || /[\\#\p{Cc}]/u.test(path))
      throw new Error('Invalid records desk request path.');
    const target = new URL(path, this.context.origin);
    if (target.origin !== this.context.origin) throw new Error('Invalid records desk request path.');
    // Earlier Nodes can report their profile but do not evaluate the profile header on a write.
    if (command && this.context.profileId) await this.capabilities();
    const mediaType = expectedDigest ? 'application/octet-stream' : 'application/json';
    const body = command ? Buffer.from(JSON.stringify(command)) : undefined;
    return new Promise((resolveResponse, reject) => {
      checkClientCertificateTime(this.credentials.certificate);
      const req = request(
        target,
        {
          method: body ? 'POST' : 'GET',
          ...this.requestOptions,
          signal: AbortSignal.timeout(10_000),
          headers: {
            ...this.requestOptions.headers,
            ...(this.context.profileId && { 'If-Saika-Profile': this.context.profileId }),
            ...(this.personId ? { 'If-Saika-Person': this.personId } : {}),
            accept: mediaType,
            ...(body ? { 'content-type': 'application/json', 'content-length': body.length } : {}),
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (res.headers['content-type']?.split(';')[0] !== (status === 200 ? mediaType : 'application/json')) {
            res.destroy();
            reject(new Error('Records desk request was declined (HTTP ' + res.statusCode + ').'));
            return;
          }
          const chunks: Buffer[] = [];
          let length = 0;
          res.on('error', () => reject(new Error('Records desk response was interrupted.')));
          res.on('data', (chunk: Buffer) => {
            length += chunk.length;
            if (length > 262144) {
              res.destroy();
              reject(new Error('Records desk response was too large.'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            try {
              const bytes = Buffer.concat(chunks);
              if (status !== 200) {
                const parsed = problem.safeParse(parseWireJson(bytes));
                reject(new NodeProblem(status, parsed.success ? parsed.data.code : 'UNKNOWN'));
                return;
              }
              if (expectedDigest && 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== expectedDigest) {
                reject(new Error('The history content digest does not match the ledger.'));
                return;
              }
              resolveResponse(parseWireJson(bytes));
            } catch {
              reject(new Error('The records desk returned invalid JSON.'));
            }
          });
        },
      );
      req.on('error', (error: NodeJS.ErrnoException) =>
        reject(
          peerCertificateTimeProblem(error) ?? new Error('Could not reach the records desk over authenticated HTTPS.'),
        ),
      );
      req.end(body);
    });
  }
}
