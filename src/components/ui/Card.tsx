import type { HTMLAttributes, ReactNode } from 'react';

export type CardTone = 'default' | 'elevated' | 'subtle';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: 'article' | 'section' | 'div' | 'aside';
  tone?: CardTone;
  selected?: boolean;
  interactive?: boolean;
  children: ReactNode;
}

const TONE_CLASS: Record<CardTone, string> = {
  default: 'ui-card',
  elevated: 'ui-card ui-card-elevated',
  subtle: 'ui-card ui-card-subtle',
};

/** Container-query-ready semantic surface card inheriting theme and custom VS Code tokens. */
export function Card({
  as: Tag = 'article',
  tone = 'default',
  selected = false,
  interactive = false,
  className = '',
  children,
  ...rest
}: CardProps) {
  const classes = [
    TONE_CLASS[tone],
    interactive || rest.onClick ? 'ui-card-interactive' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Tag
      className={classes}
      data-selected={selected ? 'true' : undefined}
      {...rest}
    >
      {children}
    </Tag>
  );
}

export default Card;
