'use client';
import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AppIcon } from './ui';

export const PageActionsContext = createContext<HTMLDivElement | null>(null);
export function PageActions({ children, inline = false }: { children: ReactNode; inline?: boolean }) {
  const target = useContext(PageActionsContext);
  const actions = <div className="flex items-center gap-2 page-actions">{children}</div>;
  return target && !inline ? createPortal(actions, target) : actions;
}
export default function PageHeader({
  title,
  actionsRef,
  onMenu,
}: {
  title: string;
  actionsRef: (element: HTMLDivElement | null) => void;
  onMenu: () => void;
}) {
  return (
    <header
      className="page-header shrink-0 flex items-center justify-between gap-3 px-4 md:px-6 border-b border-[var(--ui-border)] bg-[var(--ui-canvas)]"
      data-testid="page-header"
    >
      <div className="flex items-center gap-3 min-w-0">
        <button type="button" aria-label="Open sidebar" onClick={onMenu} className="lg:hidden icon-action">
          <AppIcon name="sidebar-open" size={18} />
        </button>
        <h1 className="text-[15px] font-semibold tracking-tight truncate">{title}</h1>
      </div>
      <div ref={actionsRef} className="flex items-center gap-2 min-w-0" />
    </header>
  );
}
