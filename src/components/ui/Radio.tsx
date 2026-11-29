import { useId, type ReactNode } from 'react';

export interface RadioProps {
  name: string;
  value: string;
  checked: boolean;
  onChange: (value: string) => void;
  label?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  id?: string;
  className?: string;
}

/** Accessible radio control using accent-color with Forms.svg sizing and focus ring. */
export function Radio({
  name,
  value,
  checked,
  onChange,
  label,
  ariaLabel,
  disabled = false,
  size = 'md',
  id,
  className = '',
}: RadioProps) {
  const autoId = useId();
  const inputId = id ?? autoId;

  return (
    <label
      htmlFor={inputId}
      className={`ui-check-label ${disabled ? 'is-disabled' : ''} ${className}`.trim()}
    >
      <input
        id={inputId}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        aria-label={label ? undefined : ariaLabel}
        disabled={disabled}
        onChange={() => onChange(value)}
        className={`ui-radio ${size === 'sm' ? 'ui-radio-sm' : ''}`.trim()}
      />
      {label && <span className="text-sm">{label}</span>}
    </label>
  );
}
