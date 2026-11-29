'use client';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  leadingIcon?: ReactNode;
}

const VARIANT_CLASS: Record<ButtonVariant, string> = {
  primary: 'ui-button ui-button-primary',
  secondary: 'ui-button',
  ghost: 'ui-button ui-button-ghost',
  danger: 'ui-button ui-button-danger',
};

/** Reusable themed action button aligned with Multiplexity CSS design tokens. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', leadingIcon, className = '', type = 'button', children, ...rest },
  ref,
) {
  const sizeClass = size === 'sm' ? 'ui-button-sm' : '';
  return (
    <button
      ref={ref}
      type={type}
      className={`${VARIANT_CLASS[variant]} ${sizeClass} ${className}`.trim()}
      {...rest}
    >
      {leadingIcon}
      {children}
    </button>
  );
});

export default Button;
