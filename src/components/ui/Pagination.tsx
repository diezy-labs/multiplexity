import { AppIcon } from './AppIcon';
import { Button } from './Button';

export interface PaginationProps {
  page: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  itemLabel?: string;
  className?: string;
}

type PageToken = number | 'ellipsis-left' | 'ellipsis-right';

function buildPageTokens(current: number, totalPages: number): PageToken[] {
  if (totalPages <= 5) {
    return Array.from({ length: totalPages }, (_, idx) => idx + 1);
  }
  const tokens: PageToken[] = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) tokens.push('ellipsis-left');
  for (let p = start; p <= end; p += 1) tokens.push(p);
  if (end < totalPages - 1) tokens.push('ellipsis-right');
  tokens.push(totalPages);
  return tokens;
}

export function Pagination({
  page,
  totalItems,
  pageSize,
  onPageChange,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  itemLabel = 'items',
  className = '',
}: PaginationProps) {
  if (totalItems <= 0 && !hasMore) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startItem = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endItem = Math.min(totalItems, safePage * pageSize);
  const tokens = buildPageTokens(safePage, totalPages);

  return (
    <nav
      aria-label="Pagination"
      className={`flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-[var(--ui-text-muted)] ${className}`.trim()}
    >
      <div className="flex items-center gap-2">
        <span>
          Showing <strong className="font-medium text-[var(--ui-text)]">{startItem}</strong>–
          <strong className="font-medium text-[var(--ui-text)]">{endItem}</strong> of{' '}
          <strong className="font-medium text-[var(--ui-text)]">{totalItems}</strong> {itemLabel}
          {hasMore ? '+' : ''}
        </span>
        {hasMore && onLoadMore && (
          <Button size="sm" variant="ghost" disabled={loadingMore} onClick={onLoadMore}>
            Load more
          </Button>
        )}
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          aria-label="Previous page"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ui-text-muted)] transition-colors hover:bg-[var(--ui-hover)] hover:text-[var(--ui-text)] disabled:opacity-40 disabled:pointer-events-none"
        >
          <AppIcon name="caret-left-small" size={14} />
        </button>

        {tokens.map(token => {
          if (typeof token !== 'number') {
            return (
              <span key={token} aria-hidden="true" className="px-1.5 text-[var(--ui-text-muted)]">
                …
              </span>
            );
          }
          const active = token === safePage;
          return (
            <button
              key={token}
              type="button"
              aria-label={`Page ${token}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onPageChange(token)}
              className={`inline-flex h-8 min-w-8 items-center justify-center rounded-lg px-2 text-xs transition-colors ${
                active
                  ? 'bg-[var(--ui-hover)] font-semibold text-[var(--ui-text)]'
                  : 'text-[var(--ui-text-muted)] hover:bg-[var(--ui-hover)] hover:text-[var(--ui-text)]'
              }`}
            >
              {token}
            </button>
          );
        })}

        <button
          type="button"
          aria-label="Next page"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ui-text-muted)] transition-colors hover:bg-[var(--ui-hover)] hover:text-[var(--ui-text)] disabled:opacity-40 disabled:pointer-events-none"
        >
          <AppIcon name="caret-right-small" size={14} />
        </button>
      </div>
    </nav>
  );
}
