import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AppIcon } from './AppIcon';
import type { McpIconName } from '@/lib/icons/mcp-icons';

export interface SecondaryNavItem {
  readonly id: string;
  readonly label: string;
  readonly title?: string;
  readonly to?: string;
  readonly href?: string;
  readonly icon?: McpIconName;
  readonly leading?: ReactNode;
  readonly trailing?: ReactNode;
  readonly active?: boolean;
  readonly badge?: string;
  readonly onClick?: () => void;
}

export interface SecondarySidebarGroup {
  readonly id: string;
  readonly label: string;
  readonly action?: ReactNode;
  readonly collapsible?: boolean;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}

export interface SecondarySidebarProps {
  readonly ariaLabel: string;
  readonly header?: ReactNode;
  readonly items?: readonly SecondaryNavItem[];
  readonly footer?: ReactNode;
  readonly className?: string;
  readonly children?: ReactNode;
}

/** Shared secondary navigation rail used across Library, Settings, and Chat workspaces. */
export function SecondarySidebar({
  ariaLabel,
  header,
  items = [],
  footer,
  className = '',
  children,
}: SecondarySidebarProps) {
  return (
    <nav
      aria-label={ariaLabel}
      className={className ? `secondary-nav ${className}` : 'secondary-nav'}
    >
      {header ? <div className="secondary-nav-header">{header}</div> : null}
      {items.length > 0 && (
        <div className="secondary-nav-list">
          {items.map(item => {
            const content = (
              <>
                {item.leading ?? (item.icon ? <AppIcon name={item.icon} size={15} /> : null)}
                <span className="min-w-0 flex-1 truncate text-sm">{item.label}</span>
                {item.badge ? (
                  <span className="secondary-nav-badge">{item.badge}</span>
                ) : null}
                {item.trailing}
              </>
            );
            const cls = 'secondary-nav-item';
            const selected = item.active ? 'true' : undefined;
            if (item.to) {
              return (
                <Link
                  key={item.id}
                  to={item.to}
                  title={item.title}
                  className={cls}
                  aria-current={item.active ? 'page' : undefined}
                  data-selected={selected}
                  onClick={item.onClick}
                >
                  {content}
                </Link>
              );
            }
            if (item.href) {
              return (
                <a
                  key={item.id}
                  href={item.href}
                  title={item.title}
                  className={cls}
                  aria-current={item.active ? 'page' : undefined}
                  data-selected={selected}
                  onClick={item.onClick}
                >
                  {content}
                </a>
              );
            }
            return (
              <button
                key={item.id}
                type="button"
                title={item.title}
                className={cls}
                aria-current={item.active ? 'page' : undefined}
                data-selected={selected}
                onClick={item.onClick}
              >
                {content}
              </button>
            );
          })}
        </div>
      )}
      {children}
      {footer ? <div className="secondary-nav-footer">{footer}</div> : null}
    </nav>
  );
}

export interface SecondaryShellProps {
  readonly sidebar: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
  readonly width?: 'compact' | 'chat';
  readonly sidebarOpen?: boolean;
}

/** Shared two-column page shell pairing a left secondary sidebar with main content. */
export function SecondaryShell({
  sidebar,
  children,
  className = '',
  width = 'compact',
  sidebarOpen = true,
}: SecondaryShellProps) {
  const mode = width === 'chat' ? 'secondary-shell secondary-shell-chat' : 'secondary-shell';
  return (
    <div
      className={className ? `${mode} ${className}` : mode}
      data-sidebar-open={width === 'chat' ? (sidebarOpen ? 'true' : 'false') : undefined}
    >
      {sidebar}
      <div className="secondary-shell-main min-w-0">{children}</div>
    </div>
  );
}
