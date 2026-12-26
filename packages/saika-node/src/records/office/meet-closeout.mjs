// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { execFile } from 'node:child_process';
import { createHash, createPublicKey } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { approvedAction, requireAppointment } from '../../authority-registry.mjs';
import { readLocalRecord } from '../../client/office-client.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest } from '../../procedure-validation.mjs';
import { ApiError, isMalformedWireDocument, RecordIntegrityError, resourceRef, validateRecord } from '../../wire.mjs';
import { archivedOfficeInventory } from '../archive/archive-office-closeout.mjs';

import { verifyOfficeCloseout } from './office-closeout-statement.mjs';

/**
 * The field resources of a meet closeout, which reads its final field register.
 * @typedef {Exclude<ReturnType<typeof archivedOfficeInventory>['fieldResources'], string>} FieldRegister
 */

const run = promisify(execFile);
const verifier = fileURLToPath(new URL('../../office-closeout.mjs', import.meta.url));
function scopeFor(meetId) {
  return { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
}

// The live inventory holds ledger rows, which have a null prototype; the signed statement holds parsed JSON.
export function closeoutCutMatches(live, statement) {
  // Reopening the service can change the connection status while retaining the same persisted positions.
  const signedExchange = { ...statement.exchange },
    currentExchange = { ...live.exchange };
  delete signedExchange.transportState;
  delete currentExchange.transportState;
  return (
    isDeepStrictEqual(currentExchange, signedExchange, { skipPrototype: true }) &&
    ['cases', 'uploads', 'activeEvidenceHolds', 'fieldResources', 'meetCloseout'].every((k) =>
      isDeepStrictEqual(live[k], statement[k], { skipPrototype: true }),
    )
  );
}

export class MeetCloseout {
  constructor(db, { config, clock = () => Date.now() }) {
    this.db = db;
    this.files = config.meetCloseout;
    this.clock = clock;
    this.available = hasTable(db, 'meet_closures');
  }

  lookup(actor) {
    return (
      this.available &&
      this.db
        .prepare('SELECT record FROM meet_closures WHERE workspace=? AND meet=?')
        .get(actor.workspaceId, actor.meetId)
    );
  }
  list(actor, after) {
    const row = this.lookup(actor);
    if (!row || (after && after >= actor.meetId)) return [];
    this.requireMandate(actor);
    return [actor.meetId];
  }
  requireMandate(actor) {
    requireAppointment(
      this.db,
      actor,
      scopeFor(actor.meetId),
      'CloseMeet',
      this.clock(),
      'MEET_CUSTODIAN_MANDATE_REQUIRED',
    );
  }
  get(actor, id) {
    const row = id === actor.meetId && this.lookup(actor);
    if (actor.permission !== 'meet-custodian' || !row) throw new ApiError(404, 'NOT_FOUND');
    this.requireMandate(actor);
    return JSON.parse(row.record);
  }
  authorize(actor, cmd) {
    const { workspaceId, meetId } = actor;
    if (actor.permission !== 'meet-custodian' || cmd.targetId !== meetId || cmd.payload.meetId !== meetId)
      throw new ApiError(403, 'MEET_CLOSEOUT_SCOPE_DENIED');
    const now = this.clock();
    this.requireMandate(actor);
    const approval = approvedAction(workspaceId, actor, 'CloseMeet', authorityPayloadDigest(cmd.payload), now);
    const evidence = this.db
      .prepare("SELECT expected_digest,scope FROM blob_uploads WHERE workspace=? AND upload_id=? AND state='VERIFIED'")
      .get(workspaceId, cmd.payload.authorityEvidenceId);
    if (
      !evidence ||
      JSON.parse(evidence.scope).meetId !== meetId ||
      JSON.parse(evidence.scope).coverage !== 'MEET' ||
      !approval.evidenceRefs.some((ref) => ref.digest === evidence.expected_digest)
    )
      throw new ApiError(403, 'MEET_CLOSEOUT_AUTHORITY_EVIDENCE_REQUIRED');
    return approval;
  }

  async prepare(actor, cmd) {
    const approval = this.authorize(actor, cmd);
    if (this.lookup(actor)) throw new ApiError(409, 'MEET_ALREADY_CLOSED');
    const { archiveDirectory, statementFile, custodianPublicKeyFile, originalFiles } = this.files;
    const p = cmd.payload;
    try {
      const bytes = await readLocalRecord(statementFile);
      if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== p.closeoutManifestDigest)
        throw new ApiError(409, 'MEET_CLOSEOUT_MANIFEST_DIGEST_MISMATCH');
      const args = [
        verifier,
        'verify',
        '--archive',
        archiveDirectory,
        '--sha256',
        approval.archiveDigest.slice(7),
        '--key',
        custodianPublicKeyFile,
        '--statement',
        statementFile,
        '--field-register',
        approval.fieldRegisterDigest,
        '--for-meet',
      ];
      for (const f of originalFiles) args.push('--original', f);
      const { stdout } = await run(process.execPath, args, {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      const signed = /** @type {any} The signed statement is verified below. */ (parseWireJson(bytes)),
        verified = JSON.parse(stdout);
      verifyOfficeCloseout(signed, verified.statement, createPublicKey(await readLocalRecord(custodianPublicKeyFile)));
      if (
        !verified.verified ||
        signed.statement.workspaceId !== actor.workspaceId ||
        signed.statement.meetId !== actor.meetId
      )
        throw new ApiError(409, 'MEET_CLOSEOUT_SCOPE_MISMATCH');
      if (
        !isDeepStrictEqual(
          [...signed.statement.meetCloseout.caseDispositions.dispositionIds].sort(),
          [...p.unresolvedDispositionIds].sort(),
        )
      )
        throw new ApiError(409, 'MEET_CASE_DISPOSITIONS_MISMATCH');
      return { bytes, statement: signed.statement, approval };
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(
        409,
        'MEET_CLOSEOUT_VERIFICATION_FAILED',
        'The signed manifest, archived case dispositions or backup could not be verified.',
      );
    }
  }

  record(actor, cmd, prepared) {
    if (this.lookup(actor)) throw new ApiError(409, 'MEET_ALREADY_CLOSED');
    const approval = this.authorize(actor, cmd);
    if (!prepared || !isDeepStrictEqual(prepared.approval, approval))
      throw new ApiError(409, 'MEET_CLOSEOUT_APPROVAL_CHANGED');
    const { statement, bytes } = prepared;
    const { workspaceId, meetId, personId, appointmentId, appointmentGeneration } = actor;
    let live;
    try {
      live = archivedOfficeInventory(
        this.db,
        actor,
        approval.fieldRegisterDigest,
        cmd.payload.unresolvedDispositionIds,
      );
    } catch (error) {
      // The live records no longer support the signed cut: they differ from it, or a filed record it names is
      // missing or malformed. Storage, SQLite and programming errors keep their own status.
      if (error instanceof RecordIntegrityError || isMalformedWireDocument(error) || error.code === 'NOT_FOUND')
        throw new ApiError(409, 'MEET_CLOSEOUT_CUT_CHANGED');
      throw error;
    }
    if (!closeoutCutMatches(live, statement)) throw new ApiError(409, 'MEET_CLOSEOUT_CUT_CHANGED');
    if (
      /** @type {FieldRegister} */ (live.fieldResources).runsNotEnded.length ||
      /** @type {FieldRegister} */ (live.fieldResources).claimsRequiringReview.length ||
      !['REGISTERED_CUT_RECONCILED', 'NO_EXCHANGE_RECORDED'].includes(live.exchange.state)
    )
      throw new ApiError(409, 'MEET_CLOSEOUT_RECONCILIATION_REQUIRED');
    const record = validateRecord('MeetClosureRecord', {
      state: 'CLOSED',
      workspaceId,
      meetId,
      commandId: cmd.commandId,
      closedByPersonId: personId,
      appointmentId,
      appointmentGeneration,
      closedAt: new Date(this.clock()).toISOString(),
      authorityEvidenceId: cmd.payload.authorityEvidenceId,
      closeoutManifestDigest: cmd.payload.closeoutManifestDigest,
      archiveDigest: approval.archiveDigest,
      fieldRegisterDigest: approval.fieldRegisterDigest,
      caseDispositionDigest: live.meetCloseout.caseDispositions.digest,
      unresolvedDispositionIds: live.meetCloseout.caseDispositions.dispositionIds,
    });
    this.db
      .prepare('INSERT INTO meet_closures(workspace,meet,record,manifest,approval) VALUES(?,?,?,?,?)')
      .run(workspaceId, meetId, JSON.stringify(record), bytes, JSON.stringify(approval));
    return resourceRef('meet-closures', meetId);
  }
}
