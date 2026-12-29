// SPDX-License-Identifier: Apache-2.0
/** Behaviour the Range Officer, possible-malfunction and EST complaint dialogs share, and where they differ. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentType } from 'react';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { EstComplaintSignalControl } from '@/renderer/presentation/components/EstComplaintSignalControl';
import type { IncidentReportDialogProps } from '@/renderer/presentation/components/IncidentReportDialogProps';
import { QualificationMalfunctionSignalControl } from '@/renderer/presentation/components/QualificationMalfunctionSignalControl';
import { RangeOfficerRequestControl } from '@/renderer/presentation/components/RangeOfficerRequestControl';
import { useEventSubscriptions } from '@/renderer/presentation/hooks/useEventSubscriptions';
import { useMqttStore } from '@/renderer/presentation/stores/mqttStore';
import { mqttService } from '@/renderer/services/mqttService';
import { mqttContract } from '@/shared/ipc/contracts/mqtt.contract';

import { emit, installMockElectronAPI } from '../../../../helpers/mockElectronAPI';
import { serviceData } from '../../../../helpers/serviceData';
import { stubShotAudio } from '../../../../helpers/shotAudio';

import {
  cleared,
  complaint,
  context,
  idleComplaint,
  idleMalfunction,
  idleRequest,
  malfunction,
  request,
  signalId,
} from './signalFixtures';

vi.mock('@/renderer/services/mqttService');
vi.mock('@/assets/sounds/shot.wav', () => ({ default: 'mock-shot-sound.wav' }));

const mqtt = vi.mocked(mqttService);

interface DialogLabels {
  name: string;
  Dialog: ComponentType<IncidentReportDialogProps>;
  options: [string, string][];
  textarea: string;
  declareButton: string;
  declaring: string;
  clearButton: RegExp;
}

interface DialogCase<State, Declare, Clear> extends DialogLabels {
  get: Mock<() => Promise<State>>;
  declare: Mock<(input: Declare) => Promise<State>>;
  clear: Mock<(input: Clear) => Promise<State>>;
  idle: Awaited<State>;
  active: Awaited<State>;
  cleared: Awaited<State>;
  clearInput: Clear;
  /** Raw arguments for a padded observation and a blank one, before IPC validation. */
  declareInputs: [Declare, Declare];
}

const stored = 'Stored on this Lane. It will be published automatically after MQTT reconnects.';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function errorParagraph(text: string): HTMLElement {
  const element = screen.getByText(text);
  expect(element.tagName).toBe('P');
  expect(element.className).toBe('mt-4 text-sm text-red-400');
  return element;
}

function describeDialog<State, Declare, Clear>(dialog: DialogCase<State, Declare, Clear>) {
  describe(`${dialog.name} dialog`, () => {
    const { Dialog, get: read, declare, clear } = dialog;

    beforeEach(() => {
      vi.clearAllMocks();
      mqtt.getDirectorMembership.mockReturnValue(new Promise(() => undefined));
      mqtt.getSafetyState.mockReturnValue(new Promise(() => undefined));
      useMqttStore.setState({ status: 'connected', error: null });
      mqtt.getMqttStatus.mockResolvedValue(serviceData(mqttContract.procedures.getMqttStatus, { status: 'connected' }));
      mqtt.getEstComplaintContext.mockRejectedValue(new Error('no preview'));
      read.mockResolvedValue(dialog.idle);
      declare.mockResolvedValue(dialog.active);
      clear.mockResolvedValue(dialog.cleared);
    });

    it('preserves the message limit, choices and initial selection', async () => {
      render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
      expect(await screen.findByLabelText(dialog.textarea)).toHaveAttribute('maxlength', '500');
      const options = screen
        .queryAllByRole('option')
        .map((option) => [option.getAttribute('value'), option.textContent]);
      expect(options).toEqual(dialog.options);
      expect(screen.queryByRole<HTMLSelectElement>('combobox')?.value).toBe(dialog.options[0]?.[0]);
    });

    if (Dialog === RangeOfficerRequestControl) {
      it('shows the warning only while Safety concern is selected', async () => {
        render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
        const select = await screen.findByRole('combobox');
        fireEvent.change(select, { target: { value: 'SAFETY' } });
        expect(screen.getByText(/does not issue a STOP/)).toBeVisible();
        fireEvent.change(select, { target: { value: 'OTHER' } });
        expect(screen.queryByText(/does not issue a STOP/)).toBeNull();
      });
    }

    it('reads the signal on mount and each time it opens', async () => {
      const props = { onClose: vi.fn(), onActiveChange: vi.fn() };
      const { rerender } = render(<Dialog isOpen={false} {...props} />);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

      rerender(<Dialog isOpen {...props} />);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      rerender(<Dialog isOpen={false} {...props} />);
      rerender(<Dialog isOpen {...props} />);

      await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    });

    it('reads once when it mounts already open', async () => {
      render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
      await waitFor(() => expect(read).toHaveBeenCalledOnce());
      await act(async () => {});

      expect(read).toHaveBeenCalledOnce();
    });

    it('keeps a declaration that completes while an older read is still pending', async () => {
      const props = { onClose: vi.fn(), onActiveChange: vi.fn() };
      const { rerender } = render(<Dialog isOpen={false} {...props} />);
      await waitFor(() => expect(read).toHaveBeenCalledOnce());
      const staleRead = deferred<Awaited<State>>();
      read.mockReturnValueOnce(staleRead.promise);
      rerender(<Dialog isOpen {...props} />);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(2));

      fireEvent.click(screen.getByRole('button', { name: dialog.declareButton }));
      expect(await screen.findByRole('button', { name: dialog.clearButton })).toBeEnabled();
      await act(async () => staleRead.resolve(dialog.idle));

      expect(screen.getByRole('button', { name: dialog.clearButton })).toBeEnabled();
      expect(props.onActiveChange).toHaveBeenLastCalledWith(true);
    });

    it('reports whether the signal is active', async () => {
      read.mockResolvedValue(dialog.active);
      const onActiveChange = vi.fn();

      render(<Dialog isOpen={false} onClose={vi.fn()} onActiveChange={onActiveChange} />);

      expect(onActiveChange).toHaveBeenNthCalledWith(1, false);
      await waitFor(() => expect(onActiveChange).toHaveBeenLastCalledWith(true));
    });

    it('shows the stored-on-Lane notice for an active signal only while MQTT is disconnected', async () => {
      read.mockResolvedValue(dialog.active);
      useMqttStore.setState({ status: 'disconnected' });
      const { unmount } = render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);

      expect(await screen.findByText(stored)).toHaveClass('text-sm text-amber-300');
      unmount();

      useMqttStore.setState({ status: 'connected' });
      render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
      expect(await screen.findByRole('button', { name: dialog.clearButton })).toBeInTheDocument();
      expect(screen.queryByText(stored)).not.toBeInTheDocument();
    });

    it('updates the stored-on-Lane notice when MQTT connects or drops while it is open', async () => {
      installMockElectronAPI();
      stubShotAudio();
      read.mockResolvedValue(dialog.active);
      mqtt.getMqttStatus.mockResolvedValue(
        serviceData(mqttContract.procedures.getMqttStatus, { status: 'disconnected' }),
      );
      function Lane() {
        useEventSubscriptions();
        return <Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />;
      }
      render(<Lane />);
      expect(await screen.findByText(stored)).toBeInTheDocument();

      act(() => emit('mqttStatusChanged', { status: 'connected' }));
      await waitFor(() => expect(screen.queryByText(stored)).not.toBeInTheDocument());
      act(() => emit('mqttStatusChanged', { status: 'disconnected' }));
      expect(await screen.findByText(stored)).toBeInTheDocument();
      vi.unstubAllGlobals();
    });

    it('shows a failed read until a later read succeeds', async () => {
      const props = { onClose: vi.fn(), onActiveChange: vi.fn() };
      const { rerender } = render(<Dialog isOpen={false} {...props} />);
      await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      read.mockRejectedValueOnce(new Error('Signal store unavailable'));

      rerender(<Dialog isOpen {...props} />);
      await waitFor(() => errorParagraph('Signal store unavailable'));
      rerender(<Dialog isOpen={false} {...props} />);
      rerender(<Dialog isOpen {...props} />);

      await waitFor(() => expect(screen.queryByText('Signal store unavailable')).not.toBeInTheDocument());
    });

    it('shows the busy label while declaring, then the active signal', async () => {
      const pending = deferred<Awaited<State>>();
      declare.mockReturnValue(pending.promise);
      render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
      await waitFor(() => expect(read).toHaveBeenCalledOnce());

      fireEvent.click(screen.getByRole('button', { name: dialog.declareButton }));

      const busy = await screen.findByRole('button', { name: dialog.declaring });
      expect(busy).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
      pending.resolve(dialog.active);
      expect(await screen.findByRole('button', { name: dialog.clearButton })).toBeEnabled();
    });

    it('shows a failed declaration and enables the form again', async () => {
      declare.mockRejectedValue(new Error('Lane is not ready'));
      render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
      await waitFor(() => expect(read).toHaveBeenCalledOnce());

      fireEvent.click(screen.getByRole('button', { name: dialog.declareButton }));

      await waitFor(() => errorParagraph('Lane is not ready'));
      expect(screen.getByRole('button', { name: dialog.declareButton })).toBeEnabled();
    });

    it('sends the observation the way this dialog normalizes it', async () => {
      render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
      await waitFor(() => expect(read).toHaveBeenCalledOnce());
      declare.mockRejectedValue(new Error('Lane is not ready'));

      fireEvent.change(screen.getByLabelText(dialog.textarea), { target: { value: '  Jammed slide  ' } });
      fireEvent.click(screen.getByRole('button', { name: dialog.declareButton }));
      await waitFor(() => expect(declare).toHaveBeenLastCalledWith(dialog.declareInputs[0]));
      await waitFor(() => expect(screen.getByRole('button', { name: dialog.declareButton })).toBeEnabled());

      fireEvent.change(screen.getByLabelText(dialog.textarea), { target: { value: '   ' } });
      fireEvent.click(screen.getByRole('button', { name: dialog.declareButton }));
      await waitFor(() => expect(declare).toHaveBeenLastCalledWith(dialog.declareInputs[1]));
    });

    it('clears by signal identity, shows a failed clear and empties the draft afterwards', async () => {
      render(<Dialog isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
      await waitFor(() => expect(read).toHaveBeenCalledOnce());
      fireEvent.change(screen.getByLabelText(dialog.textarea), { target: { value: 'Draft' } });
      fireEvent.click(screen.getByRole('button', { name: dialog.declareButton }));
      const clearButton = await screen.findByRole('button', { name: dialog.clearButton });
      clear.mockRejectedValueOnce(new Error('Clear rejected'));

      fireEvent.click(clearButton);
      await waitFor(() => errorParagraph('Clear rejected'));
      fireEvent.click(screen.getByRole('button', { name: dialog.clearButton }));

      expect(await screen.findByLabelText(dialog.textarea)).toHaveValue('');
      expect(clear).toHaveBeenCalledTimes(2);
      expect(clear).toHaveBeenLastCalledWith(dialog.clearInput);
      expect(screen.queryByText('Clear rejected')).not.toBeInTheDocument();
    });
  });
}

describeDialog({
  name: 'Range Officer request',
  Dialog: RangeOfficerRequestControl,
  get: mqtt.getRangeOfficerRequest,
  declare: mqtt.requestRangeOfficer,
  options: [
    ['ASSISTANCE', 'General assistance'],
    ['EQUIPMENT', 'Equipment'],
    ['TARGET', 'Target'],
    ['SCORING', 'Scoring'],
    ['SAFETY', 'Safety concern'],
    ['OTHER', 'Other'],
  ],
  clear: mqtt.clearRangeOfficerRequest,
  idle: idleRequest,
  active: request({ category: 'EQUIPMENT' }),
  cleared: request({ category: 'EQUIPMENT', ...cleared }),
  textarea: 'Details (optional)',
  declareButton: 'Call Range Officer',
  declaring: 'Requesting…',
  clearButton: /Clear request/,
  clearInput: { requestId: signalId },
  declareInputs: [{ category: 'ASSISTANCE', message: '  Jammed slide  ' }, { category: 'ASSISTANCE' }],
});

describeDialog({
  name: 'possible malfunction',
  Dialog: QualificationMalfunctionSignalControl,
  get: mqtt.getQualificationMalfunctionSignal,
  declare: mqtt.declareQualificationMalfunction,
  options: [],
  clear: mqtt.clearQualificationMalfunctionSignal,
  idle: idleMalfunction,
  active: malfunction(),
  cleared: malfunction(cleared),
  textarea: 'Observation (optional)',
  declareButton: 'Declare possible malfunction',
  declaring: 'Declaring…',
  clearButton: /Clear after official acknowledgement/,
  clearInput: { signalId },
  declareInputs: [{ message: 'Jammed slide' }, {}],
});

describeDialog({
  name: 'EST complaint',
  Dialog: EstComplaintSignalControl,
  get: mqtt.getEstComplaintSignal,
  declare: mqtt.declareEstComplaint,
  options: [
    ['SHOT_VALUE', 'Displayed shot value'],
    ['SHOT_NOT_REGISTERED', 'Shot missing or unexpected zero'],
    ['TARGET_FAILURE', 'Target failure'],
    ['TARGET_MEDIA_ADVANCE', 'Paper or rubber strip advance'],
    ['OTHER', 'Other EST issue'],
  ],
  clear: mqtt.clearEstComplaintSignal,
  idle: idleComplaint,
  active: complaint(),
  cleared: complaint(cleared),
  textarea: 'Observation (optional)',
  declareButton: 'Raise EST complaint',
  declaring: 'Raising…',
  clearButton: /Clear after official acknowledgement/,
  clearInput: { signalId },
  declareInputs: [{ issue: 'SHOT_VALUE', message: 'Jammed slide' }, { issue: 'SHOT_VALUE' }],
});

describe('captured athlete snapshot', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mqtt.getMqttStatus.mockResolvedValue(serviceData(mqttContract.procedures.getMqttStatus, { status: 'connected' }));
  });

  it('lists athlete, position, shots and exposure for a possible malfunction', async () => {
    mqtt.getQualificationMalfunctionSignal.mockResolvedValue(
      malfunction({
        context: { ...context, timedTargetProgramId: 'rapid-4s', exposureIndex: 2, startNumber: null },
      }),
    );

    const { container } = render(
      <QualificationMalfunctionSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />,
    );

    await screen.findByText('Official attention requested');
    const list = container.ownerDocument.querySelector('dl')!;
    expect(list.className).toBe('mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-zinc-200');
    expect([...list.children].map((item) => `${item.tagName}:${item.textContent}`)).toEqual([
      'DT:Athlete',
      'DD:Test Athlete',
      'DT:Position',
      'DD:MATCH, stage 2, series 3',
      'DT:Shots recorded',
      'DD:3 / 5',
      'DT:Exposure',
      'DD:3',
    ]);
  });

  it('adds the last recorded shot before the exposure for an EST complaint', async () => {
    const receivedAt = '2026-09-04T00:00:00.100Z';
    const pending = deferred<ReturnType<typeof complaint>>();
    mqtt.getEstComplaintSignal.mockReturnValue(pending.promise);
    const restored = complaint({
      context: {
        ...context,
        seriesShotLimit: null,
        timedTargetProgramId: 'rapid-4s',
        exposureIndex: 0,
        lastShot: {
          shotId: '55555555-5555-4555-8555-555555555555',
          shotNumberInSeries: 3,
          firedAt: receivedAt,
          receivedAt,
        },
      },
    });

    render(<EstComplaintSignalControl isOpen onClose={vi.fn()} onActiveChange={vi.fn()} />);
    expect(await screen.findByRole('option', { name: 'Target failure' })).toBeInTheDocument();
    pending.resolve(restored);
    const signal = await screen.findByRole('status');
    expect(signal).toHaveTextContent('Target failure');
    const list = signal.querySelector('dl')!;
    expect([...list.children].map((item) => `${item.tagName}:${item.textContent}`)).toEqual([
      'DT:Athlete',
      'DD:#12 Test Athlete',
      'DT:Position',
      'DD:MATCH, stage 2, series 3',
      'DT:Shots recorded',
      'DD:3',
      'DT:Last recorded shot',
      `DD:#3 at ${new Date(receivedAt).toLocaleTimeString()}`,
      'DT:Exposure',
      'DD:1',
    ]);
    expect([...list.querySelectorAll('dt')].every((term) => term.className === 'text-zinc-400')).toBe(true);
  });
});
