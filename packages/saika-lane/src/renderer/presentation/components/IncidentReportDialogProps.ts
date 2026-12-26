// SPDX-License-Identifier: Apache-2.0

export interface IncidentReportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onActiveChange: (active: boolean) => void;
}
