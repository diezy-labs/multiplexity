'use client';
import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AppIcon } from './ui';

export const PageActionsContext = createContext<HTMLDivElement | null>(null);
export const PageTitleExtraContext = createContext<HTMLDivElement | null>(null);

export function PageActions({ children, inline = false }: { children: ReactNode; inline?: boolean }) {
  const target = useContext(PageActionsContext);
  const actions = <div className="flex items-center gap-2 page-actions">{children}</div>;
  return target && !inline ? createPortal(actions, target) : actions;
}

/** Renders controls immediately to the right of the header page title. */
export function PageTitleExtra({ children }: { children: ReactNode }) {
  const target = useContext(PageTitleExtraContext);
  return target ? createPortal(children, target) : null;
}

export default function PageHeader({
  title,
  actionsRef,
  titleExtraRef,
  globalActions,
  onMenu,
}: {
  title: string;
  actionsRef: (element: HTMLDivElement | null) => void;
  titleExtraRef?: (element: HTMLDivElement | null) => void;
  globalActions?: ReactNode;
  onMenu: () => void;
}) {
  return (
    <header
      className="page-header shrink-0 flex items-center justify-between gap-2 sm:gap-3 px-3 sm:px-4 md:px-6 border-b border-[color-mix(in_srgb,var(--ui-border)_58%,transparent)] bg-[var(--ui-canvas)]"
      data-testid="page-header"
    >
      <div className="flex items-center gap-2 min-w-0 shrink-0 sm:shrink">
        <button type="button" aria-label="Open sidebar" onClick={onMenu} className="lg:hidden icon-action shrink-0">
          <AppIcon name="sidebar-open" size={18} />
        </button>
        <h1 className="text-[15px] font-semibold tracking-tight truncate">{title}</h1>
        {titleExtraRef && <div ref={titleExtraRef} className="flex items-center gap-1.5 shrink-0" />}
      </div>
      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
        <div ref={actionsRef} className="flex items-center gap-1.5 sm:gap-2 min-w-0" />
        {globalActions && <div className="flex items-center gap-1 shrink-0 pl-1">{globalActions}</div>}
      </div>
    </header>
  );
}
