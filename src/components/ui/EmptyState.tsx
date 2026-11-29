import type { ReactNode } from 'react';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

/** Consistent empty-state callout with optional icon and primary follow-up action. */
export function EmptyState({ icon, title, description, action, className = '' }: EmptyStateProps) {
  return (
    <div className={`ui-empty-state ${className}`.trim()}>
      {icon && <div aria-hidden="true" className="ui-empty-state-icon">{icon}</div>}
      <p className="text-sm font-medium">{title}</p>
      {description && <p className="text-xs opacity-70 max-w-md">{description}</p>}
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

export default EmptyState;
