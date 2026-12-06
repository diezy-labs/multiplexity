'use client';
import type { ComposerModeOption } from '@/lib/ai/composer';
import { AppIcon } from './AppIcon';

export interface ComposerModeMenuProps<T extends string = string> {
  modes: readonly ComposerModeOption<T>[];
  activeMode: T | null;
  onSelect: (next: T | null) => void;
  disabled?: boolean;
  legend?: string;
}

/** Single-select tool-switching menu with explicit latency/cost disclosure and toggle-off support. */
export function ComposerModeMenu<T extends string = string>({
  modes,
  activeMode,
  onSelect,
  disabled = false,
  legend = 'Mode',
}: ComposerModeMenuProps<T>) {
  return (
    <fieldset className="composer-menu-group">
      <legend>{legend}</legend>
      {modes.map((item) => {
        const active = activeMode === item.id;
        const itemDisabled = disabled || !!item.disabled;
        return (
          <button
            key={item.id}
            type="button"
            className="composer-menu-item"
            aria-label={item.label}
            aria-pressed={active}
            title={item.disabledReason || item.description}
            disabled={itemDisabled}
            onClick={() => onSelect(active ? null : item.id)}
          >
            <span className="composer-menu-lead" aria-hidden="true">
              {active ? <AppIcon name="check" size={14} /> : item.icon ? <AppIcon name={item.icon} size={15} /> : null}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{item.label}</span>
              {item.description && (
                <span className="block truncate text-[11px] opacity-65">{item.description}</span>
              )}
            </span>
            {item.latencyHint && (
              <span className="composer-menu-hint" aria-hidden="true">
                {item.latencyHint}
              </span>
            )}
          </button>
        );
      })}
    </fieldset>
  );
}

export interface ComposerModeChipProps<T extends string = string> {
  modes: readonly ComposerModeOption<T>[];
  activeMode: T | null;
  onClear: () => void;
  disabled?: boolean;
}

/** Single active exclusive capability chip with removable clear-off affordance. */
export function ComposerModeChip<T extends string = string>({
  modes,
  activeMode,
  onClear,
  disabled = false,
}: ComposerModeChipProps<T>) {
  if (!activeMode) return null;
  const active = modes.find((item) => item.id === activeMode);
  const label = active?.label ?? activeMode;
  return (
    <div className="composer-mode-row" aria-live="polite">
      <span className="composer-mode" data-testid="composer-mode">
        {active?.icon ? <AppIcon name={active.icon} size={13} className="text-[var(--custom-focus,var(--ui-accent))]" /> : <span aria-hidden="true" className="ui-badge-dot" />}
        <span>{label}</span>
        {active?.latencyHint && (
          <span className="text-[11px] opacity-70" aria-hidden="true">
            · {active.latencyHint}
          </span>
        )}
        <button
          type="button"
          className="icon-action"
          aria-label={`Remove mode ${label}`}
          disabled={disabled}
          onClick={onClear}
        >
          <AppIcon name="x-small" size={14} />
        </button>
      </span>
    </div>
  );
}
