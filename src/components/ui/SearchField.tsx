'use client';
import type { InputHTMLAttributes } from 'react';
import { AppIcon } from './AppIcon';

export interface SearchFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  readonly wrapperClassName?: string;
}

/** Symmetric icon-prefixed search input that prevents first-character border clipping. */
export function SearchField({ wrapperClassName = '', className = '', ...rest }: SearchFieldProps) {
  return (
    <label className={`ui-input-box ${wrapperClassName}`.trim()}>
      <AppIcon name="search" size={14} className="text-[var(--ui-text-muted)] flex-none" />
      <input
        type="search"
        className={`ui-input-bare ${className}`.trim()}
        {...rest}
      />
    </label>
  );
}

export default SearchField;
