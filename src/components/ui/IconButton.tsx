import type { ButtonHTMLAttributes } from 'react';
import type { McpIconName } from '@/lib/icons/mcp-icons';
import { AppIcon } from './AppIcon';

export type IconButtonVariant = 'ghost' | 'outline';
export type IconButtonSize = 'sm' | 'md';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  icon: McpIconName;
  ariaLabel: string;
  variant?: IconButtonVariant;
  size?: IconButtonSize;
  active?: boolean;
}

/** Accessible square icon-only button matching Forms.svg sm (28px) and md (32px) specs. */
export function IconButton({
  icon,
  ariaLabel,
  variant = 'ghost',
  size = 'md',
  active = false,
  type = 'button',
  className = '',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={ariaLabel}
      aria-pressed={rest['aria-pressed'] ?? (active ? true : undefined)}
      data-variant={variant}
      data-size={size}
      className={`ui-icon-btn ui-icon-btn-${variant} ui-icon-btn-${size} ${className}`.trim()}
      {...rest}
    >
      <AppIcon name={icon} size={size === 'sm' ? 14 : 16} />
    </button>
  );
}
