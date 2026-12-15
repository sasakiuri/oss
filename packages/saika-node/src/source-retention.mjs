// SPDX-License-Identifier: MIT
// @ts-check
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { inspectLedger } from './ledger-format.mjs';
import { localLedgerPath } from './ledger-location.mjs';
import { validateRecord } from './wire.mjs';

export function reviewSourceRetention(db, digest, retainUntil) {
  validateRecord('Digest', digest);
  validateRecord('Timestamp', retainUntil);
  db.exec('BEGIN');
  try {
    const { workspaceId, meetId } = inspectLedger(db);
    const verified = db
      .prepare("SELECT 1 FROM blob_uploads WHERE workspace=? AND expected_digest=? AND state='VERIFIED' LIMIT 1")
      .get(workspaceId, digest);
    if (!verified) throw new Error('No verified original with this digest in this ledger.');
    const exists = (name) => db.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(name);
    // Older ledgers may predate candidate jobs or evidence holds. When their tables
    // do exist, resolve references from each reserved cut, including superseded editions.
    const activeJobs = exists('candidate_reservations')
      ? db
          .prepare(
            `
      SELECT r.job AS jobId,r.candidate AS candidateId,s.state
        FROM candidate_job_status s JOIN candidate_reservations r ON r.job=s.job
        WHERE s.state IN ('QUEUED','RUNNING') AND r.workspace=? AND r.meet=?
          AND (json_extract(r.cut,'$.qualification.digest')=? OR EXISTS (
            SELECT 1 FROM json_each(r.cut,'$.inputSubmissionIds') i
            JOIN venue_result_submissions v ON v.workspace=r.workspace AND v.meet=r.meet AND v.id=i.value
            JOIN json_each(v.record,'$.artifactRefs') a WHERE json_extract(a.value,'$.digest')=?))
        ORDER BY r.job`,
          )
          .all(workspaceId, meetId, digest, digest)
      : [];
    const activeHoldIds = exists('evidence_holds')
      ? db
          .prepare(
            `
      SELECT DISTINCT h.hold_id FROM blob_uploads b JOIN active_evidence_hold_items h
        ON h.workspace=b.workspace AND h.upload_id=b.upload_id
        WHERE b.workspace=? AND b.expected_digest=? AND b.state='VERIFIED' ORDER BY h.hold_id`,
          )
          .all(workspaceId, digest)
          .map((row) => row.hold_id)
      : [];
    const reviewedAt = new Date();
    let state = 'RETAIN_VERIFIED_ORIGINAL';
    if (reviewedAt.getTime() < Date.parse(retainUntil)) state = 'WITHIN_RETENTION_PERIOD';
    else if (activeJobs.length) state = 'WAIT_FOR_JOBS';
    else if (activeHoldIds.length) state = 'EVIDENCE_HOLD';
    return {
      workspaceId,
      meetId,
      digest,
      retainUntil,
      reviewedAt: reviewedAt.toISOString(),
      state,
      activeJobs,
      activeHoldIds,
    };
  } finally {
    db.exec('ROLLBACK');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let db;
  try {
    const { positionals, values } = parseArgs({
      options: { 'retain-until': { type: 'string' }, follow: { type: 'boolean' } },
      allowPositionals: true,
    });
    if (positionals.length !== 2 || !values['retain-until'])
      throw new Error('Usage: source-retention.mjs DATABASE SOURCE_DIGEST --retain-until UTC_TIMESTAMP [--follow]');
    const [database, digest] = positionals;
    db = new DatabaseSync(localLedgerPath(database), { readOnly: true });
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=5000');
    let previous;
    for (;;) {
      const report = reviewSourceRetention(db, digest, values['retain-until']);
      const current = JSON.stringify([report.state, report.activeJobs, report.activeHoldIds]);
      if (current !== previous) console.log(JSON.stringify(report));
      if (!values.follow || report.state !== 'WAIT_FOR_JOBS') break;
      previous = current;
      await delay(500);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    db?.close();
  }
}
