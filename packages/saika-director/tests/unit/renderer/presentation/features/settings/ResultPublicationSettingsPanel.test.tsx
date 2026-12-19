import { resultPublicationService } from '@/renderer/services';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { getReviewSettings, setReviewSettings } = vi.mocked(resultPublicationService, true);

import { ResultPublicationSettingsPanel } from '@/renderer/presentation/features/settings/ResultPublicationSettingsPanel';

describe('ResultPublicationSettingsPanel', () => {
  it('saves each review requirement independently', async () => {
    getReviewSettings.mockResolvedValue(
      ok({
        requireObservationReviews: true,
        requireIncidentReports: true,
        requireFinalRecoveriesComplete: true,
        requireProtestCasesComplete: true,
        requireEquipmentChecksComplete: true,
      }),
    );
    setReviewSettings.mockImplementation(async (data) => ok({ requireObservationReviews: true, ...data }));
    render(<ResultPublicationSettingsPanel />);
    fireEvent.click(await screen.findByLabelText('Require completed or voided Final recovery cases'));
    fireEvent.click(screen.getByLabelText('Require completed equipment checks and recorded Jury adjudications'));
    fireEvent.click(screen.getByRole('button', { name: 'Save official result checks' }));
    await waitFor(() =>
      expect(setReviewSettings).toHaveBeenCalledWith({
        requireObservationReviews: true,
        requireIncidentReports: true,
        requireFinalRecoveriesComplete: false,
        requireProtestCasesComplete: true,
        requireEquipmentChecksComplete: false,
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('checks saved');
  });

  it('shows a failed load as error text and a failed save as its message', async () => {
    getReviewSettings.mockResolvedValue(fail('Review settings are unavailable'));
    const { unmount } = render(<ResultPublicationSettingsPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Error: Review settings are unavailable$/);
    unmount();

    getReviewSettings.mockResolvedValue(
      ok({
        requireObservationReviews: true,
        requireIncidentReports: true,
        requireFinalRecoveriesComplete: true,
        requireProtestCasesComplete: true,
        requireEquipmentChecksComplete: true,
      }),
    );
    setReviewSettings.mockResolvedValue(fail('Review settings were not saved', 'VALIDATION_ERROR'));
    render(<ResultPublicationSettingsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Save official result checks' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/^Review settings were not saved$/);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
