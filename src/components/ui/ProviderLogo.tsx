import { APP_PROVIDER_LOGO, PROVIDER_LOGOS, type ProviderLogoSlug } from '@/lib/icons/provider-logos';
import type { McpIconName } from '@/lib/icons/mcp-icons';
import { AppIcon } from './AppIcon';

export interface ProviderLogoProps {
  /** Library app or connector provider ID (e.g., `databases`, `code-review`, `bitbucket`). */
  appId: string;
  /** Optional explicit provider SVG slug override. */
  slug?: ProviderLogoSlug;
  /** Fallback monochrome icon name when no external brand SVG exists (e.g., internal SSH tools). */
  fallbackIcon: McpIconName;
  /** Visual size in pixels. */
  size?: number;
  className?: string;
}

/**
 * Renders the verified external provider brand SVG mark centered inside a crisp tile,
 * falling back cleanly to `<AppIcon />` when no external brand mark applies.
 */
export function ProviderLogo({ appId, slug, fallbackIcon, size = 20, className }: ProviderLogoProps) {
  const resolvedSlug = slug ?? APP_PROVIDER_LOGO[appId];
  const spec = resolvedSlug ? PROVIDER_LOGOS[resolvedSlug] : undefined;

  if (!spec) {
    return (
      <span className={`library-icon ${className ?? ''}`.trim()}>
        <AppIcon name={fallbackIcon} size={size} />
      </span>
    );
  }

  const isAdaptive = spec.color === 'currentColor';
  return (
    <span
      className={`library-icon ${isAdaptive ? 'library-icon--adaptive' : 'library-icon--brand'} ${className ?? ''}`.trim()}
      data-provider-logo={resolvedSlug}
    >
      <svg
        width={size}
        height={size}
        viewBox={spec.viewBox}
        fill={spec.color}
        aria-hidden="true"
        focusable="false"
        className="shrink-0 block"
      >
        {spec.paths.map((d, idx) => (
          <path key={idx} d={d} />
        ))}
      </svg>
    </span>
  );
}
