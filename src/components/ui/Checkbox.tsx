import { useEffect, useId, useRef, type ReactNode } from 'react';

export interface CheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  id?: string;
  className?: string;
}

/** Accessible checkbox control with native indeterminate sync and Forms.svg focus styling. */
export function Checkbox({
  checked,
  indeterminate = false,
  onCheckedChange,
  label,
  ariaLabel,
  disabled = false,
  size = 'md',
  id,
  className = '',
}: CheckboxProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <label
      htmlFor={inputId}
      className={`ui-check-label ${disabled ? 'is-disabled' : ''} ${className}`.trim()}
    >
      <input
        ref={inputRef}
        id={inputId}
        type="checkbox"
        checked={checked}
        aria-label={label ? undefined : ariaLabel}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.target.checked)}
        className={`ui-checkbox ${size === 'sm' ? 'ui-checkbox-sm' : ''}`.trim()}
      />
      {label && <span className="inline-flex items-center gap-1.5 text-sm">{label}</span>}
    </label>
  );
}
