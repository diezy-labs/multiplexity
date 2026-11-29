export interface SkeletonProps {
  variant?: 'line' | 'avatar' | 'card' | 'grid';
  rows?: number;
  cols?: number;
  label?: string;
  className?: string;
}

/** Accessible loading placeholder with reduced-motion-safe opacity pulse. */
export function Skeleton({
  variant = 'line',
  rows = 3,
  cols = 3,
  label = 'Loading content…',
  className = '',
}: SkeletonProps) {
  if (variant === 'avatar') {
    return (
      <span
        role="status"
        aria-label={label}
        className={`ui-skeleton ui-skeleton-avatar ${className}`.trim()}
      />
    );
  }

  if (variant === 'card') {
    return (
      <div role="status" aria-busy="true" aria-label={label} className={`ui-skeleton-card ${className}`.trim()}>
        <span className="ui-skeleton ui-skeleton-line w-1/3" />
        <span className="ui-skeleton ui-skeleton-line w-full" />
        <span className="ui-skeleton ui-skeleton-line w-4/5" />
      </div>
    );
  }

  if (variant === 'grid') {
    return (
      <div role="status" aria-busy="true" aria-label={label} className={`ui-skeleton-grid ${className}`.trim()}>
        {Array.from({ length: rows }).map((_, rowIdx) => (
          <div
            key={rowIdx}
            className="ui-skeleton-row"
            style={{ gridTemplateColumns: `20px repeat(${Math.max(1, cols)}, minmax(0, 1fr))` }}
          >
            <span aria-hidden="true" className="ui-skeleton ui-skeleton-avatar" />
            {Array.from({ length: Math.max(1, cols) }).map((__, colIdx) => (
              <span key={colIdx} aria-hidden="true" className="ui-skeleton ui-skeleton-line" />
            ))}
          </div>
        ))}
      </div>
    );
  }

  return (
    <span role="status" aria-label={label} className={`ui-skeleton ui-skeleton-line ${className}`.trim()} />
  );
}
