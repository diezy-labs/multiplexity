import type { ReactNode } from 'react';

export interface InlineCarouselProps {
  ariaLabel: string;
  children: ReactNode;
  className?: string;
}

/** Horizontal scroll-snap track for evidence, artifact, or structured result cards. */
export function InlineCarousel({ ariaLabel, children, className = '' }: InlineCarouselProps) {
  return (
    <div
      role="region"
      aria-label={ariaLabel}
      tabIndex={0}
      className={`inline-carousel ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export default InlineCarousel;
