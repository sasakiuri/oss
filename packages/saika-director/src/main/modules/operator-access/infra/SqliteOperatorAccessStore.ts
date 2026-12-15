import type Database from 'better-sqlite3';
import type { OperatorAuditEntry } from '@/shared/ipc/contracts';
import type { IOperatorAccessStore, StoredOperatorAccount } from '../application/OperatorAccessService';

/** `operator_accounts.payload_json`: the account with its password hash. */
interface AccountDocument {
  id: string;
  name: string;
  permissions: StoredOperatorAccount['permissions'];
  officialRoles: StoredOperatorAccount['officialRoles'];
  disabled: boolean;
  salt: string;
  passwordHash: string;
}
/** `operator_access_audit.payload_json`. */
interface AuditDocument {
  id: string;
  actorId: string | null;
  actorName: string | null;
  operation: string;
  outcome: OperatorAuditEntry['outcome'];
  recordedAt: string;
}
// Each value and its stored document convert both ways; a DTO change that would change a document fails here.
const accountDocument = (account: StoredOperatorAccount): AccountDocument => account;
const storedAccount = (document: AccountDocument): StoredOperatorAccount => document;
const auditDocument = (entry: OperatorAuditEntry): AuditDocument => entry;
const storedAudit = (document: AuditDocument): OperatorAuditEntry => document;

export class SqliteOperatorAccessStore implements IOperatorAccessStore {
  constructor(private readonly database: Database.Database) {}
  enabled() {
    return (
      (this.database.prepare('SELECT enabled FROM operator_access_settings WHERE id = 1').get() as { enabled: number })
        .enabled === 1
    );
  }
  setEnabled(enabled: boolean) {
    this.database.prepare('UPDATE operator_access_settings SET enabled = ? WHERE id = 1').run(enabled ? 1 : 0);
  }
  accounts(): StoredOperatorAccount[] {
    return (
      this.database.prepare('SELECT payload_json FROM operator_accounts ORDER BY id').all() as {
        payload_json: string;
      }[]
    ).map((row) => storedAccount(JSON.parse(row.payload_json) as AccountDocument));
  }
  saveAccount(account: StoredOperatorAccount) {
    this.database
      .prepare(
        'INSERT INTO operator_accounts (id, payload_json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json',
      )
      .run(account.id, JSON.stringify(accountDocument(account)));
  }
  appendAudit(entry: OperatorAuditEntry) {
    this.database
      .prepare('INSERT INTO operator_access_audit (id, payload_json) VALUES (?, ?)')
      .run(entry.id, JSON.stringify(auditDocument(entry)));
  }
  audit(): OperatorAuditEntry[] {
    return (
      this.database
        .prepare('SELECT payload_json FROM operator_access_audit ORDER BY sequence DESC LIMIT 100')
        .all() as { payload_json: string }[]
    ).map((row) => storedAudit(JSON.parse(row.payload_json) as AuditDocument));
  }
}
