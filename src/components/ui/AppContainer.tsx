import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { McpIconName } from '@/lib/icons/mcp-icons';
import { AppIcon } from './AppIcon';
import { AskInput } from './AskInput';
import { Badge } from './Badge';
import { Button } from './Button';
import { Skeleton } from './Skeleton';

export interface AppContainerProps {
  title: string;
  icon?: McpIconName;
  countLabel?: string;
  loading?: boolean;
  codeActive?: boolean;
  tone?: 'default' | 'elevated' | 'borderless';
  allowFullscreen?: boolean;
  fullscreen?: boolean;
  onFullscreenChange?: (open: boolean) => void;
  onToggleCode?: () => void;
  onExpand?: () => void;
  onClose?: () => void;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  onConfirm?: () => void;
  askPlaceholder?: string;
  onAsk?: (prompt: string) => void;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** Inline and Fullscreen app container frame with standardized header, skeleton loading, confirm bar, and Ask App input. */
export function AppContainer({
  title,
  icon = 'tool',
  countLabel,
  loading = false,
  codeActive = false,
  tone = 'default',
  allowFullscreen = false,
  fullscreen: controlledFullscreen,
  onFullscreenChange,
  onToggleCode,
  onExpand,
  onClose,
  confirmLabel,
  confirmDisabled = false,
  onConfirm,
  askPlaceholder,
  onAsk,
  actions,
  children,
  className = '',
}: AppContainerProps) {
  const [internalFullscreen, setInternalFullscreen] = useState(false);
  const isFullscreen = controlledFullscreen ?? internalFullscreen;

  const setFullscreen = useCallback(
    (next: boolean) => {
      if (controlledFullscreen === undefined) setInternalFullscreen(next);
      onFullscreenChange?.(next);
    },
    [controlledFullscreen, onFullscreenChange],
  );

  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isFullscreen, setFullscreen]);

  const showExpand = allowFullscreen || Boolean(onExpand);

  return (
    <section
      aria-label={title}
      role={isFullscreen ? 'dialog' : undefined}
      aria-modal={isFullscreen ? true : undefined}
      data-tone={tone}
      data-fullscreen={isFullscreen ? 'true' : 'false'}
      className={`ui-app-container ${isFullscreen ? 'ui-app-fullscreen' : ''} ${className}`.trim()}
    >
      <header className="ui-app-header">
        <div className="ui-app-title">
          <AppIcon name={icon} size={15} />
          <span className="truncate font-semibold">{title}</span>
          {countLabel && <Badge tone="accent">{countLabel}</Badge>}
        </div>
        <div className="ui-app-actions">
          {actions}
          {onToggleCode && (
            <button
              type="button"
              className="icon-action"
              aria-label="Toggle code view"
              aria-pressed={codeActive}
              onClick={onToggleCode}
            >
              <AppIcon name="code" size={15} />
            </button>
          )}
          {showExpand && !isFullscreen && (
            <button
              type="button"
              className="icon-action"
              aria-label="Expand app view"
              onClick={() => {
                onExpand?.();
                if (allowFullscreen) setFullscreen(true);
              }}
            >
              <AppIcon name="expand" size={15} />
            </button>
          )}
          {isFullscreen && (
            <button
              type="button"
              className="icon-action"
              aria-label="Exit fullscreen app"
              onClick={() => setFullscreen(false)}
            >
              <AppIcon name="collapse" size={15} />
            </button>
          )}
          {(onClose || isFullscreen) && (
            <button
              type="button"
              className="icon-action"
              aria-label="Close app view"
              onClick={() => {
                if (isFullscreen) setFullscreen(false);
                onClose?.();
              }}
            >
              <AppIcon name="x" size={15} />
            </button>
          )}
        </div>
      </header>
      <div className="ui-app-body">
        {loading ? <Skeleton variant="grid" rows={3} cols={3} label={`Loading ${title}…`} /> : children}
      </div>
      {(onConfirm || onAsk) && (
        <footer className="ui-app-footer">
          {onConfirm && confirmLabel && (
            <div className="flex justify-end">
              <Button variant="primary" size="sm" disabled={confirmDisabled} onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </div>
          )}
          {onAsk && (
            <AskInput placeholder={askPlaceholder ?? `Ask ${title}…`} onAsk={onAsk} />
          )}
        </footer>
      )}
    </section>
  );
}
