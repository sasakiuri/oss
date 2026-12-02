// SPDX-License-Identifier: MIT
import { createHash, X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:https';
import { dirname, resolve } from 'node:path';
import {
  checkClientCertificateTime,
  peerCertificateTimeProblem,
  serverIdentityOptions,
} from '@sasakiuri/saika-protocol/v3/node-tls-identity';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import type {
  IssueDecisionCommand,
  RecordBallotCommand,
  CloseBallotCommand,
  RecordCaseReceiptCommand,
  RecordAppealReceiptCommand,
  RecordPartySubmissionCommand,
  RouteCaseCommand,
  LinkCasesCommand,
  ReferToExternalAuthorityCommand,
  CloseProcedureCaseCommand,
} from '@sasakiuri/saika-protocol/v3';
import { z } from 'zod';
import { receiptDeskContext, receiptDeskId, type DeskContext } from '@/shared/ipc/contracts/receiptDesk.contract';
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
export function resourceRef<K extends string, S extends string>(kind: K, schema: S) {
  return z
    .object({ kind: z.literal(kind), schemaId: z.literal(schema), id: receiptDeskId, href: z.string() })
    .refine((ref) => ref.href === '/api/v3/resources/' + kind + '/' + ref.id);
}
const problem = z.object({ code: z.string().min(1).max(80) });
export class NodeProblem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    let message = `Records desk request was declined (HTTP ${status}).`;
    if (status === 503 && code === 'STORAGE_FAULT')
      message = 'Ledger storage is unavailable (STORAGE_FAULT). Check the saved record after storage is restored.';
    if (status === 403 && code === 'ACCESS_DENIED')
      message += ' Check the enrollment for this certificate and account before retrying.';
    if (status === 412 && code === 'PROFILE_CHANGED')
      message = 'The records desk profile changed. Reconnect and review the filing again.';
    super(message);
  }
}

export class DeskConnection {
  private readonly clientCertificate: X509Certificate;
  private constructor(
    readonly context: DeskContext,
    private readonly credentials: { ca: Buffer; cert: Buffer; key: Buffer; token: string },
    readonly personId?: string,
  ) {
    this.clientCertificate = new X509Certificate(credentials.cert);
  }
  static async open(filename: string, actorId: string, expected?: DeskContext & { personId?: string }, ballot = false) {
    let config;
    try {
      config = enrollment.parse(JSON.parse(await readFile(filename, 'utf8')));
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
      const [ca, cert, key, tokenFile] = await Promise.all(
        [config.caFile, config.certificateFile, config.keyFile, config.bearerTokenFile].map((path) =>
          readFile(resolve(dirname(filename), path)),
        ),
      );
      const token = tokenFile!.toString('utf8').trim();
      if (!/^[A-Za-z0-9._~-]{32,512}$/.test(token)) throw new Error();
      return new DeskConnection(context, { ca: ca!, cert: cert!, key: key!, token }, personId);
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
  async exchange(
    path: string,
    command?:
      | IssueDecisionCommand
      | RecordBallotCommand
      | CloseBallotCommand
      | RecordCaseReceiptCommand
      | RecordAppealReceiptCommand
      | RouteCaseCommand
      | LinkCasesCommand
      | ReferToExternalAuthorityCommand
      | CloseProcedureCaseCommand
      | RecordPartySubmissionCommand,
    expectedDigest?: string,
  ): Promise<unknown> {
    // Earlier Nodes can report their profile but do not evaluate the profile header on a write.
    if (command && this.context.profileId) await this.capabilities();
    const { ca, cert, key, token } = this.credentials;
    const mediaType = expectedDigest ? 'application/octet-stream' : 'application/json';
    const body = command ? Buffer.from(JSON.stringify(command)) : undefined;
    return new Promise((resolveResponse, reject) => {
      checkClientCertificateTime(this.clientCertificate);
      const req = request(
        new URL(path, this.context.origin),
        {
          method: body ? 'POST' : 'GET',
          ca,
          cert,
          key,
          agent: false,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
          ...serverIdentityOptions(this.context.serverPublicKeySha256),
          signal: AbortSignal.timeout(10_000),
          headers: {
            authorization: 'Bearer ' + token,
            'If-Saika-Principal': this.context.principalId,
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
