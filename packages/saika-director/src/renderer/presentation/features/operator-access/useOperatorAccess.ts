import { useRef, useState } from 'react';

import { useEvent } from '@/renderer/presentation/hooks/useEvent';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import { operatorAccessService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { OperatorAccessStatus, OperatorAccount, OperatorAuditEntry } from '@/shared/ipc/contracts';

type SaveAccountInput = Parameters<typeof operatorAccessService.saveAccount>[0];

/** One read: the status, the administration records (none when not shown, null when their read failed) and its failure. */
interface OperatorAccessRead {
  readonly status: OperatorAccessStatus;
  readonly records: { accounts: OperatorAccount[]; audit: OperatorAuditEntry[] } | null;
  readonly failure: string | null;
}

/**
 * Owns the window's operator session and keeps the operator session store current: the status, read when the panel
 * mounts, when `open` changes, after each command and whenever main reports a session change while no command runs;
 * the accounts and the audit, read while the dialog is `open` for an administrator; and the session and account
 * commands. Only the newest read stores its response. `onCommandSucceeded` runs after a command succeeded and before
 * the status is read again.
 */
export function useOperatorAccess(open: boolean, onCommandSucceeded: () => void) {
  const status = useOperatorSessionStore((state) => state.status);
  const setStatus = useOperatorSessionStore((state) => state.setStatus);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<OperatorAccount[]>([]);
  const [audit, setAudit] = useState<OperatorAuditEntry[]>([]);
  const busyRef = useRef(false);
  // A read clears the error only when the status was read; a failed records read keeps the listed records.
  const query = useScopedQuery<OperatorAccessRead>(open ? 'open' : 'closed', {
    fetch: async () => {
      const loadedStatus = unwrap(await operatorAccessService.status());
      if (!(open && loadedStatus.actor?.permissions.includes('ADMIN'))) {
        return { status: loadedStatus, records: { accounts: [], audit: [] }, failure: null };
      }
      try {
        return {
          status: loadedStatus,
          records: unwrap(await operatorAccessService.getAdministration()),
          failure: null,
        };
      } catch (caught) {
        return { status: loadedStatus, records: null, failure: errorMessage(caught) };
      }
    },
    setError,
    clearsError: 'never',
    onData: ({ status: loadedStatus, records, failure }) => {
      setStatus(loadedStatus);
      setError(failure);
      if (records) {
        setAccounts(records.accounts);
        setAudit(records.audit);
      }
    },
  });
  const load = query.reload;
  // Main sends the window's status when its operator, the sign-in requirement or the account setup changes, also
  // when the session expires. A command in progress loads the status when it ends.
  useEvent('operatorSessionChanged', () => {
    if (!busyRef.current) void load();
  });
  async function run(operation: () => ReturnType<typeof operatorAccessService.signIn>) {
    // A read in flight would report the status from before the command.
    query.visit.invalidate();
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const response = await operation();
      setStatus(unwrap(response));
      onCommandSucceeded();
      await load();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const commands = {
    signIn: (credentials: { name: string; password: string }) => run(() => operatorAccessService.signIn(credentials)),
    signOut: () => run(() => operatorAccessService.signOut()),
    setEnabled: (enabled: boolean) => run(() => operatorAccessService.setEnabled({ enabled })),
    saveAccount: (input: SaveAccountInput) => run(() => operatorAccessService.saveAccount(input)),
  };

  return { status, busy, error, accounts, audit, commands };
}
