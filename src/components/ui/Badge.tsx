import type { HTMLAttributes, ReactNode } from 'react';
import type { McpIconName } from '@/lib/icons/mcp-icons';
import { AppIcon } from './AppIcon';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: BadgeTone;
  dot?: boolean;
  icon?: ReactNode;
  iconName?: McpIconName;
  removable?: boolean;
  removeLabel?: string;
  onRemove?: () => void;
}

/** Semantic status pill / removable chip with optional non-color dot or MCP icon indicator (WCAG 1.4.1). */
export function Badge({
  tone = 'neutral',
  dot = false,
  icon,
  iconName,
  removable = false,
  removeLabel = 'Remove chip',
  onRemove,
  className = '',
  children,
  ...rest
}: BadgeProps) {
  const leading = icon ?? (iconName ? <AppIcon name={iconName} size={13} /> : null);

  return (
    <span
      data-tone={tone}
      className={`ui-badge ${removable ? 'ui-chip-removable' : ''} ${className}`.trim()}
      {...rest}
    >
      {leading}
      {!leading && dot && <span aria-hidden="true" className="ui-badge-dot" />}
      <span>{children}</span>
      {removable && onRemove && (
        <button
          type="button"
          className="ui-chip-close"
          aria-label={removeLabel}
          onClick={onRemove}
        >
          <AppIcon name="x-small" size={12} />
        </button>
      )}
    </span>
  );
}

export default Badge;
