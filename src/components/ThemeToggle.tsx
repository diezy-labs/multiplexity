'use client';

import { AppIcon } from '@/components/ui';
import { useTheme } from '@/hooks/useTheme';

export function ThemeToggle({ showLabel = false, className = '' }: { showLabel?: boolean; className?: string }) {
  const { theme, toggleTheme } = useTheme();
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={toggleTheme}
      className={`flex items-center gap-2.5 rounded-lg border border-[var(--ui-border)] bg-[var(--ui-surface)] hover:bg-[var(--ui-hover)] text-[var(--ui-text)] transition-colors ${showLabel ? 'w-full px-3 py-1.5 text-xs font-medium justify-between' : 'justify-center size-8'} ${className}`.trim()}
      aria-label={showLabel ? undefined : (isDark ? 'Switch to light mode' : 'Switch to dark mode')}
      title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
    >
      <span className="inline-flex items-center gap-2">
        <AppIcon
          name={isDark ? 'moon' : 'sun'}
          size={15}
          className="text-[var(--custom-accent,var(--ui-brand))]"
        />
        {showLabel && <span>{isDark ? 'Dark · Charcoal' : 'Day · Paper'}</span>}
      </span>
      {showLabel && (
        <span className="text-[11px] text-[var(--ui-text-muted)] uppercase tracking-wide">
          {isDark ? 'Dark' : 'Day'}
        </span>
      )}
      {showLabel && (
        <span className="sr-only">
          {isDark ? ' — Switch to light mode' : ' — Switch to dark mode'}
        </span>
      )}
    </button>
  );
}
