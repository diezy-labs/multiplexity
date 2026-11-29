import { useState, type FormEvent } from 'react';
import { AppIcon } from './AppIcon';
import { IconButton } from './IconButton';

export interface AskInputProps {
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  onAsk: (prompt: string) => void;
  onAddAction?: () => void;
  addLabel?: string;
  className?: string;
}

/** Compact single-line contextual prompt bar matching App.svg Fullscreen and UI.svg Ask App variant. */
export function AskInput({
  placeholder = 'Ask App…',
  ariaLabel = 'Ask app',
  disabled = false,
  onAsk,
  onAddAction,
  addLabel = 'Add context',
  className = '',
}: AskInputProps) {
  const [value, setValue] = useState('');

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    onAsk(trimmed);
    setValue('');
  }

  return (
    <form onSubmit={handleSubmit} className={`ui-ask-bar ${className}`.trim()}>
      {onAddAction && (
        <IconButton
          icon="add"
          size="sm"
          variant="ghost"
          ariaLabel={addLabel}
          disabled={disabled}
          onClick={onAddAction}
        />
      )}
      <input
        type="text"
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        onChange={(event) => setValue(event.target.value)}
        className="ui-ask-input"
      />
      <button
        type="submit"
        aria-label="Send prompt"
        disabled={disabled || !value.trim()}
        className="composer-send ui-ask-send"
      >
        <AppIcon name="arrow-up" size={15} />
      </button>
    </form>
  );
}
