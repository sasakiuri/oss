import { fireEvent, render, screen } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { DateInput } from '@/renderer/presentation/features/shared/common/DateInput';

it('selects another day in the stored calendar month, including west of UTC', () => {
  const onChange = vi.fn();
  render(<DateInput value="2026-01-01" onChange={onChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
  fireEvent.click(screen.getByRole('button', { name: '2' }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith('2026-01-02');
});
