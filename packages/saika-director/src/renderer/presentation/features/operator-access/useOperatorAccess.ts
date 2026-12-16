import { useCallback, useEffect, useRef, useState } from 'react';

import { useEvent } from '@/renderer/presentation/hooks/useEvent';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import { operatorAccessService } from '@/renderer/services';
import { errorMessage, unwrap } from '@/renderer/services/serviceError';
import type { OperatorAccount, OperatorAuditEntry } from '@/shared/ipc/contracts';

type SaveAccountInput = Parameters<typeof operatorAccessService.saveAccount>[0];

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
  const generation = useRef(0);
  const busyRef = useRef(false);
  const load = useCallback(async () => {
    const current = ++generation.current;
    try {
      const response = await operatorAccessService.status();
      if (current !== generation.current) return;
      const loadedStatus = unwrap(response);
      setStatus(loadedStatus);
      setError(null);
      if (open && loadedStatus.actor?.permissions.includes('ADMIN')) {
        const administration = await operatorAccessService.getAdministration();
        if (current !== generation.current) return;
        const records = unwrap(administration);
        setAccounts(records.accounts);
        setAudit(records.audit);
      } else {
        setAccounts([]);
        setAudit([]);
      }
    } catch (error) {
      if (current === generation.current) setError(errorMessage(error));
    }
  }, [open, setStatus]);
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  // Main sends the window's status when its operator, the sign-in requirement or the account setup changes, also
  // when the session expires. A command in progress loads the status when it ends.
  useEvent('operatorSessionChanged', () => {
    if (!busyRef.current) void load();
  });
  async function run(operation: () => ReturnType<typeof operatorAccessService.signIn>) {
    generation.current++;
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
