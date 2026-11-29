import type { HTMLAttributes, ReactNode } from 'react';

export type CardTone = 'default' | 'elevated' | 'subtle';

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: 'article' | 'section' | 'div' | 'aside';
  tone?: CardTone;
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
  className = '',
  children,
  ...rest
}: CardProps) {
  return (
    <Tag className={`${TONE_CLASS[tone]} ${className}`.trim()} {...rest}>
      {children}
    </Tag>
  );
}

export default Card;
