import { act, fireEvent, render as renderView, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBusProvider } from '@/renderer/events/EventBusProvider';
import { OperatorAccessPanel } from '@/renderer/presentation/features/operator-access/OperatorAccessPanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import { operatorAccessService } from '@/renderer/services';

import { TestEventBus } from '../../../../../helpers/renderer/TestEventBus';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

let bus: TestEventBus;
const render = (ui: ReactElement) => renderView(<EventBusProvider bus={bus}>{ui}</EventBusProvider>);

vi.mock('@/renderer/services', () => ({
  operatorAccessService: {
    status: vi.fn(),
    signIn: vi.fn(),
    saveAccount: vi.fn(),
    setEnabled: vi.fn(),
    getAdministration: vi.fn(),
  },
}));
describe('OperatorAccessPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    bus = new TestEventBus();
    useOperatorSessionStore.setState({ status: null, actorGeneration: 0 });
  });
  it('reads the status again when main reports a session change and keeps it in the session store', async () => {
    const signedOut = { enabled: true, setupRequired: false, actor: null, expiresAt: null };
    const operator = {
      id: '00000000-0000-4000-8000-000000000002',
      name: 'Range A',
      permissions: ['OPERATE' as const],
      officialRoles: [],
      disabled: false,
    };
    vi.mocked(operatorAccessService.status).mockResolvedValue(
      ok({ ...signedOut, actor: operator, expiresAt: '2026-12-16T10:30:00.000Z' }),
    );
    render(<OperatorAccessPanel />);
    expect(await screen.findByRole('button', { name: 'Operator: Range A' })).toBeInTheDocument();

    vi.mocked(operatorAccessService.status).mockResolvedValue(ok(signedOut));
    act(() => bus.emit('operatorSessionChanged', signedOut));

    expect(
      await screen.findByRole('button', { name: 'Operator: Signed out · changes restricted' }),
    ).toBeInTheDocument();
    expect(operatorAccessService.status).toHaveBeenCalledTimes(2);
    expect(useOperatorSessionStore.getState().status).toEqual(signedOut);
  });
  it('counts an operator change only for this window, not when an administrator saves another account', async () => {
    const admin = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Admin A',
      permissions: ['ADMIN' as const],
      officialRoles: [],
      disabled: false,
    };
    const signedIn = { enabled: true, setupRequired: false, actor: admin, expiresAt: '2026-12-16T10:30:00.000Z' };
    vi.mocked(operatorAccessService.status).mockResolvedValue(ok(signedIn));
    vi.mocked(operatorAccessService.getAdministration).mockResolvedValue(ok({ accounts: [admin], audit: [] }));
    vi.mocked(operatorAccessService.saveAccount).mockResolvedValue(ok(signedIn));
    const dispatched = vi.spyOn(window, 'dispatchEvent');
    render(<OperatorAccessPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Operator: Admin A' }));
    fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Range B' } });
    fireEvent.change(screen.getByLabelText('New password (at least 10 characters)'), {
      target: { value: 'a long password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save operator account' }));

    await waitFor(() => expect(operatorAccessService.status).toHaveBeenCalledTimes(3));
    expect(useOperatorSessionStore.getState().actorGeneration).toBe(0);
    expect(dispatched.mock.calls.map(([event]) => event.type)).not.toContain('saika-operator-session-change');
    dispatched.mockRestore();

    vi.mocked(operatorAccessService.status).mockResolvedValue(
      ok({ enabled: true, setupRequired: false, actor: null, expiresAt: null }),
    );
    act(() =>
      bus.emit('operatorSessionChanged', { enabled: true, setupRequired: false, actor: null, expiresAt: null }),
    );
    await waitFor(() => expect(useOperatorSessionStore.getState().actorGeneration).toBe(1));
  });
  it('retains an authentication failure and does not report that the operator signed in', async () => {
    vi.mocked(operatorAccessService.status).mockResolvedValue(
      ok({ enabled: true, setupRequired: false, actor: null, expiresAt: null }),
    );
    vi.mocked(operatorAccessService.signIn).mockResolvedValue(
      fail('Invalid operator name or password', 'COMMAND_ERROR'),
    );
    render(<OperatorAccessPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Signed out/ }));
    fireEvent.change(screen.getByLabelText('Operator name'), { target: { value: 'Range A' } });
    fireEvent.change(screen.getByLabelText('Operator password'), { target: { value: 'incorrect' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid operator name or password');
    expect(screen.queryByText('Signed in: Range A')).not.toBeInTheDocument();
  });
  it('creates the first administrator without automatically requiring sign-in for operations', async () => {
    vi.mocked(operatorAccessService.status).mockResolvedValue(
      ok({ enabled: false, setupRequired: true, actor: null, expiresAt: null }),
    );
    vi.mocked(operatorAccessService.saveAccount).mockResolvedValue(
      ok({ enabled: false, setupRequired: true, actor: null, expiresAt: null }),
    );
    render(<OperatorAccessPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /Manual operation/ }));
    expect(screen.getByText('Create the first administrator')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Admin A' } });
    fireEvent.change(screen.getByLabelText('New password (at least 10 characters)'), {
      target: { value: 'a long password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save operator account' }));
    await waitFor(() =>
      expect(operatorAccessService.saveAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Admin A',
          permissions: ['ADMIN'],
          officialRoles: [],
          password: 'a long password',
        }),
      ),
    );
    expect(operatorAccessService.setEnabled).not.toHaveBeenCalled();
  });
  it('shows failed status and administration loads and a failed account save as their messages', async () => {
    vi.mocked(operatorAccessService.status).mockResolvedValue(fail('Access status is unavailable'));
    const { unmount } = render(<OperatorAccessPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Operator: Access status unavailable' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Access status is unavailable$/);
    unmount();

    vi.mocked(operatorAccessService.status).mockResolvedValue(
      ok({
        enabled: true,
        setupRequired: false,
        actor: {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Admin A',
          permissions: ['ADMIN' as const],
          officialRoles: [],
          disabled: false,
        },
        expiresAt: null,
      }),
    );
    vi.mocked(operatorAccessService.getAdministration).mockResolvedValue(fail('Operator records are unavailable'));
    vi.mocked(operatorAccessService.saveAccount).mockResolvedValue(fail('Account name is already used', 'CONFLICT'));
    render(<OperatorAccessPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Operator: Admin A' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Operator records are unavailable$/);
    fireEvent.change(screen.getByLabelText('Account name'), { target: { value: 'Range B' } });
    fireEvent.change(screen.getByLabelText('New password (at least 10 characters)'), {
      target: { value: 'a long password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save operator account' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/^Account name is already used$/));
    expect(operatorAccessService.saveAccount).toHaveBeenCalledOnce();
  });
});
