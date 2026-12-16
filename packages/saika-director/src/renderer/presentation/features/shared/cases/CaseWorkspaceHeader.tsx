import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

interface CaseWorkspaceHeaderProps {
  readonly icon: LucideIcon;
  readonly title: string;
  /** Shown after the title, such as the number of active holds. */
  readonly badge?: ReactNode;
  readonly description: ReactNode;
  /** The workspace actions on the right: Refresh, and the button that opens a case. */
  readonly actions: ReactNode;
}

/** The title, description and actions of a case workspace. */
export function CaseWorkspaceHeader({ icon: Icon, title, badge, description, actions }: CaseWorkspaceHeaderProps) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex items-center gap-2">
          <Icon size={17} aria-hidden="true" />
          <h2 className="text-sm font-semibold text-vscode-text">{title}</h2>
          {badge}
        </div>
        <p className="mt-1 text-xs leading-5 text-vscode-text-muted">{description}</p>
      </div>
      {actions}
    </header>
  );
}
