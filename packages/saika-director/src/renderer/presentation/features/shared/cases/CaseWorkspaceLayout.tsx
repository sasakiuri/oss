import type { ReactNode } from 'react';

import { InlineError } from '../common/InlineError';

import { CaseListItem } from './CaseListItem';

interface CaseWorkspaceLayoutProps<TCase extends { readonly id: string }> {
  /** The workspace header, usually a `CaseWorkspaceHeader`. */
  readonly header: ReactNode;
  /** Sections between the header and the error, such as summary cards. */
  readonly summary?: ReactNode;
  readonly error: string | null;
  readonly loading: boolean;
  readonly loadingText: string;
  /** Forms and sections between the loading line and the case list. */
  readonly children?: ReactNode;
  /** Shown above the list area; the panel decides when there is nothing to list. */
  readonly empty?: ReactNode;
  /** The cases, oldest first; the list shows the newest first. */
  readonly cases: readonly TCase[];
  /** The list heading before the count, such as "Cases". */
  readonly listLabel: string;
  /** The list's height limit, such as `max-h-[42rem]`. */
  readonly listHeightClass: string;
  readonly selectedCaseId: string | null;
  readonly onSelect: (caseId: string) => void;
  /** The text of one list row. */
  readonly renderItem: (record: TCase) => ReactNode;
  /** The selected case's detail, or null to show `placeholder`. */
  readonly detail: ReactNode;
  readonly placeholder: string;
}

/**
 * The view shell of a case workspace: header, error, loading line, forms, and the case list beside the selected
 * case. The list appears once there is a case.
 */
export function CaseWorkspaceLayout<TCase extends { readonly id: string }>({
  header,
  summary,
  error,
  loading,
  loadingText,
  children,
  empty,
  cases,
  listLabel,
  listHeightClass,
  selectedCaseId,
  onSelect,
  renderItem,
  detail,
  placeholder,
}: CaseWorkspaceLayoutProps<TCase>) {
  return (
    <div className="space-y-4">
      {header}
      {summary}

      {error && (
        <InlineError as="div" size="13px">
          {error}
        </InlineError>
      )}
      {loading && <p className="text-[13px] text-vscode-text-muted">{loadingText}</p>}

      {children}
      {empty}

      {cases.length > 0 && (
        <div className="grid min-h-80 gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
          <aside className="overflow-hidden rounded-[3px] border border-vscode-border bg-vscode-bg">
            <div className="border-b border-vscode-border px-3 py-2 text-xs font-semibold text-vscode-text">
              {listLabel} ({cases.length})
            </div>
            <div className={`${listHeightClass} overflow-auto`}>
              {[...cases].reverse().map((record) => (
                <CaseListItem
                  key={record.id}
                  selected={record.id === selectedCaseId}
                  onSelect={() => onSelect(record.id)}
                >
                  {renderItem(record)}
                </CaseListItem>
              ))}
            </div>
          </aside>

          <section className="min-w-0">
            {detail ?? <p className="text-xs text-vscode-text-muted">{placeholder}</p>}
          </section>
        </div>
      )}
    </div>
  );
}
