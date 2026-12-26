// SPDX-License-Identifier: Apache-2.0
import { renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';

import { useFocusTrap } from '@/renderer/presentation/hooks/useFocusTrap';

function createContainer(...buttonLabels: string[]): HTMLDivElement {
  const container = document.createElement('div');
  container.tabIndex = -1;
  for (const label of buttonLabels) {
    const btn = document.createElement('button');
    btn.textContent = label;
    container.appendChild(btn);
  }
  document.body.appendChild(container);
  return container;
}

describe('useFocusTrap', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('wraps the first Shift+Tab from the panel to its last enabled control', async () => {
    const user = userEvent.setup();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    const container = createContainer('Close', 'JSON', 'Start');
    const buttons = container.querySelectorAll('button');
    buttons[2]!.disabled = true;
    renderHook(() => useFocusTrap(true, { current: container }));
    expect(document.activeElement).toBe(container);

    await user.tab({ shift: true });

    expect(document.activeElement).toBe(buttons[1]);
  });

  it('wraps through the summary of a closed details and its controls only when open', () => {
    const container = createContainer('Close');
    const close = container.querySelector('button')!;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    const input = document.createElement('input');
    details.append(summary, input);
    container.append(details);
    renderHook(() => useFocusTrap(true, { current: container }));
    const tab = (shiftKey: boolean) => {
      const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, cancelable: true, bubbles: true });
      document.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };

    close.focus();
    tab(true);
    expect(document.activeElement).toBe(summary);
    tab(false);
    expect(document.activeElement).toBe(close);
    details.open = true;
    tab(true);
    expect(document.activeElement).toBe(input);
    tab(false);
    expect(document.activeElement).toBe(close);
  });

  it('wraps both ways when the Target actions following the last tab are disabled', () => {
    const container = createContainer('Close', 'JSON', 'Start');
    const buttons = container.querySelectorAll('button');
    renderHook(() => useFocusTrap(true, { current: container }));
    buttons[2]!.disabled = true;
    buttons[1]!.focus();
    for (const shiftKey of [false, true]) {
      const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, cancelable: true, bubbles: true });
      document.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(buttons[shiftKey ? 1 : 0]);
    }
  });

  it('moves focus to the container when isActive=true', () => {
    const container = createContainer('A', 'B');
    const ref = { current: container };

    renderHook(() => useFocusTrap(true, ref));

    expect(document.activeElement).toBe(container);
  });

  it('does not move focus when isActive=false', () => {
    const container = createContainer('A');
    const ref = { current: container };

    renderHook(() => useFocusTrap(false, ref));

    expect(document.activeElement).not.toBe(container);
  });

  it('restores focus to the previous element when isActive changes to false', () => {
    const outer = document.createElement('button');
    outer.textContent = 'outer';
    document.body.appendChild(outer);
    outer.focus();

    const container = createContainer('A');
    const ref = { current: container };

    const { rerender } = renderHook(({ active }) => useFocusTrap(active, ref), { initialProps: { active: true } });

    expect(document.activeElement).toBe(container);

    rerender({ active: false });

    expect(document.activeElement).toBe(outer);
  });

  it('wraps focus from the last element to the first on Tab key', () => {
    const container = createContainer('first', 'last');
    const ref = { current: container };
    const buttons = container.querySelectorAll('button');

    renderHook(() => useFocusTrap(true, ref));

    // Set focus to the last element
    buttons[1]!.focus();
    expect(document.activeElement).toBe(buttons[1]);

    // Fire Tab key
    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);

    expect(document.activeElement).toBe(buttons[0]);
  });

  it('wraps focus from the first element to the last on Shift+Tab key', () => {
    const container = createContainer('first', 'last');
    const ref = { current: container };
    const buttons = container.querySelectorAll('button');

    renderHook(() => useFocusTrap(true, ref));

    buttons[0]!.focus();
    expect(document.activeElement).toBe(buttons[0]);

    const event = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(event);

    expect(document.activeElement).toBe(buttons[1]);
  });

  it('does not change focus for non-Tab keys', () => {
    const container = createContainer('A', 'B');
    const ref = { current: container };
    const buttons = container.querySelectorAll('button');

    renderHook(() => useFocusTrap(true, ref));

    buttons[0]!.focus();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    expect(document.activeElement).toBe(buttons[0]);
  });

  it('removes listener on unmount', () => {
    const container = createContainer('first', 'last');
    const ref = { current: container };
    const buttons = container.querySelectorAll('button');

    const { unmount } = renderHook(() => useFocusTrap(true, ref));
    unmount();

    const lastButton = buttons[1] as HTMLButtonElement;
    lastButton.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));

    // Listener removed, so focus does not wrap
    expect(document.activeElement).toBe(lastButton);
  });

  it('does nothing on Tab in a container with no focusable elements', () => {
    const container = document.createElement('div');
    container.tabIndex = -1;
    document.body.appendChild(container);
    const ref = { current: container };

    renderHook(() => useFocusTrap(true, ref));

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));

    expect(document.activeElement).toBe(container);
  });
});
