// SPDX-License-Identifier: Apache-2.0
import { vistaService } from '@/renderer/services';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { getSettings, setSettings } = vi.mocked(vistaService, true);

import { VistaSettingsPanel } from '@/renderer/presentation/features/settings/VistaSettingsPanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import type { OperatorAccessStatus } from '@/shared/ipc/contracts';

const settings = {
  enabled: false,
  port: 45832,
  running: false,
  endpoints: [],
  sourceId: 'source',
  pairingSecret: 'private-pairing-secret',
  error: null,
};
afterEach(() => {
  cleanup();
  getSettings.mockReset();
  useOperatorSessionStore.setState(useOperatorSessionStore.getInitialState());
});
describe('Vista settings', () => {
  it('applies sharing settings and exposes the pairing secret only on request', async () => {
    getSettings.mockResolvedValue(ok(settings));
    setSettings.mockResolvedValue(
      ok({ ...settings, enabled: true, running: true, endpoints: ['http://192.168.1.10:45832'] }),
    );
    render(<VistaSettingsPanel />);
    const secret = await screen.findByLabelText('Vista pairing secret');
    expect(secret).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show pairing secret' }));
    expect(secret).toHaveAttribute('type', 'text');
    fireEvent.click(screen.getByLabelText('Enable Vista sharing'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply Vista settings' }));
    await waitFor(() => expect(setSettings).toHaveBeenCalledWith({ enabled: true, port: 45832 }));
    expect(await screen.findByText('Sharing enabled')).toBeInTheDocument();
    expect(screen.getByText('http://192.168.1.10:45832')).toBeInTheDocument();
  });

  it('shows a failed load and a failed apply as their messages', async () => {
    getSettings.mockResolvedValue(fail('Vista settings are unavailable'));
    const { unmount } = render(<VistaSettingsPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Vista settings are unavailable$/);
    unmount();

    getSettings.mockResolvedValue(ok(settings));
    setSettings.mockResolvedValue(fail('Port 45832 is already in use', 'CONFLICT'));
    render(<VistaSettingsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Apply Vista settings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Port 45832 is already in use$/);
    expect(screen.getByRole('button', { name: 'Apply Vista settings' })).toBeEnabled();
  });
});

const signedOut: OperatorAccessStatus = { enabled: true, setupRequired: false, actor: null, expiresAt: null };
const admin: OperatorAccessStatus = {
  ...signedOut,
  actor: {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Admin',
    permissions: ['ADMIN'],
    officialRoles: [],
    disabled: false,
  },
  expiresAt: '2026-12-19T12:00:00.000Z',
};

it.each([admin, { ...signedOut, enabled: false }])(
  'discards the previous pairing secret when access ends ($enabled)',
  async (initial) => {
    const { setStatus } = useOperatorSessionStore.getState();
    setStatus(initial);
    getSettings
      .mockResolvedValueOnce(ok(settings))
      .mockResolvedValueOnce(fail('Sign in required'))
      .mockResolvedValueOnce(ok(settings));
    render(<VistaSettingsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show pairing secret' }));
    act(() => setStatus(signedOut));
    expect(screen.queryByLabelText('Vista pairing secret')).toBeNull();
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in required');
    act(() => setStatus(admin));
    expect(await screen.findByLabelText('Vista pairing secret')).toHaveAttribute('type', 'password');
  },
);
