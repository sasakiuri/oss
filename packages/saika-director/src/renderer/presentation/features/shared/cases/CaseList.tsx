import type { ReactNode } from 'react';

import { CaseListItem } from './CaseListItem';

interface CaseListProps<TCase extends { readonly id: string }> {
  /** The grid columns, such as `lg:grid-cols-[17rem_minmax(0,1fr)]`. */
  readonly columnsClass: string;
  /** The cases in the order they are listed. */
  readonly cases: readonly TCase[];
  readonly loading: boolean;
  /** Shown in the list once loading finished without a case. */
  readonly emptyText: string;
  readonly selectedCaseId: string | null;
  readonly onSelect: (caseId: string) => void;
  /** The text of one list row. */
  readonly renderItem: (record: TCase) => ReactNode;
  /** The selected case's detail, beside the list. */
  readonly detail: ReactNode;
}

/** A compact case list beside the selected case, for workspaces that keep their case form above the list. */
export function CaseList<TCase extends { readonly id: string }>({
  columnsClass,
  cases,
  loading,
  emptyText,
  selectedCaseId,
  onSelect,
  renderItem,
  detail,
}: CaseListProps<TCase>) {
  return (
    <div className={`grid gap-4 ${columnsClass}`}>
      <div className="overflow-hidden rounded-[3px] border border-vscode-border">
        {cases.length === 0 && !loading && <p className="p-3 text-xs text-vscode-text-muted">{emptyText}</p>}
        {cases.map((record) => (
          <CaseListItem key={record.id} selected={record.id === selectedCaseId} onSelect={() => onSelect(record.id)}>
            {renderItem(record)}
          </CaseListItem>
        ))}
      </div>

      {detail}
    </div>
  );
}
