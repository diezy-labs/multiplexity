import { useId } from 'react';

export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  ariaLabel?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  id?: string;
  className?: string;
}

/** Accessible native checkbox switch control preserving keyboard Space & screen reader state. */
export function Switch({
  checked,
  onCheckedChange,
  label,
  ariaLabel,
  disabled = false,
  size = 'md',
  id,
  className = '',
}: SwitchProps) {
  const autoId = useId();
  const inputId = id ?? autoId;

  return (
    <label
      htmlFor={inputId}
      className={`ui-switch-label ${disabled ? 'is-disabled' : ''} ${className}`.trim()}
    >
      <input
        id={inputId}
        type="checkbox"
        role="switch"
        checked={checked}
        aria-checked={checked}
        aria-label={label ? undefined : ariaLabel}
        disabled={disabled}
        onChange={(event) => onCheckedChange(event.target.checked)}
        className={`ui-switch ${size === 'sm' ? 'ui-switch-sm' : ''}`.trim()}
        {...({ switch: '' } as Record<string, string>)}
      />
      {label && <span className="text-sm">{label}</span>}
    </label>
  );
}
